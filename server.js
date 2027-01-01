const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();

app.use(cors());
app.use(express.json({ limit: '64kb' }));
app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
});

function isValidParam(val) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    return trimmed.length > 0 && trimmed.length <= 200 && !/[\x00-\x1F\x7F]/.test(trimmed);
}

// Serve Staff Control Center dashboard (index.html)
const DASHBOARD_HTML = path.join(__dirname, 'index.html');
app.get(['/', '/dashboard'], (_req, res) => {
    res.sendFile(DASHBOARD_HTML);
});

const AUTH_TOKEN = process.env.AUTH_TOKEN;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || '').trim();
const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

const DAYS_OF_WEEK = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

const httpClient = axios.create({
    timeout: 15000
});

async function fetchCatalogFromSupabase() {
    if (!isSupabaseConfigured) {
        const err = new Error('SUPABASE_URL dan SUPABASE_ANON_KEY belum dikonfigurasi.');
        err.statusCode = 503;
        throw err;
    }

    const url = `${SUPABASE_URL}/rest/v1/animes?select=*,episodes(*,sources:episode_sources(*))&order=popularity_rank.asc.nullslast,release_year.desc`;
    const response = await httpClient.get(url, {
        headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
            Accept: 'application/json'
        }
    });

    const list = Array.isArray(response.data) ? response.data : [];
    return list.map((anime) => ({
        ...anime,
        episodes: Array.isArray(anime.episodes)
            ? [...anime.episodes].sort((a, b) => (a.number || 0) - (b.number || 0))
            : []
    }));
}

function buildSchedule(catalog) {
    return DAYS_OF_WEEK.map((day) => ({
        day,
        animeList: catalog.filter(
            (anime) => String(anime.broadcast_day || '').toLowerCase() === day.toLowerCase()
        )
    }));
}

// Health check
app.get('/health', (_req, res) => {
    res.json({
        status: 'ok',
        supabaseConfigured: isSupabaseConfigured
    });
});

// Full Home feed matching AnimeApiService.getHomeFeed()
app.get('/api/home', async (_req, res) => {
    try {
        const catalog = await fetchCatalogFromSupabase();
        const featured = catalog.filter((a) => a.is_featured);
        const latestEpisodes = [...catalog].sort(
            (a, b) => (b.release_year * 100 + (b.latest_episode || 0)) - (a.release_year * 100 + (a.latest_episode || 0))
        );
        const popular = catalog
            .filter((a) => a.is_popular)
            .sort((a, b) => (a.popularity_rank || Number.MAX_SAFE_INTEGER) - (b.popularity_rank || Number.MAX_SAFE_INTEGER));

        res.json({
            featured: featured.length > 0 ? featured : catalog.slice(0, 3),
            latestEpisodes,
            popular: popular.length > 0 ? popular : catalog.slice(0, 6),
            schedule: buildSchedule(catalog),
            isUsingMockData: false
        });
    } catch (error) {
        console.error('Error /api/home:', error.message);
        res.status(error.statusCode || 500).json({
            status: 'error',
            message: error.message || 'Gagal memuat home feed'
        });
    }
});

// Search & Filter matching AnimeApiService.searchAnime()
app.get('/api/anime', async (req, res) => {
    try {
        const q = String(req.query.q || '').trim().toLowerCase();
        const genre = String(req.query.genre || '').trim().toLowerCase();
        const status = String(req.query.status || '').trim().toLowerCase();
        const yearParam = req.query.year !== undefined ? Number(req.query.year) : NaN;

        const catalog = await fetchCatalogFromSupabase();
        const filtered = catalog.filter((anime) => {
            const matchQuery = !q ||
                String(anime.title || '').toLowerCase().includes(q) ||
                String(anime.alt_title || '').toLowerCase().includes(q) ||
                String(anime.studio || '').toLowerCase().includes(q);
            const matchGenre = !genre || genre === 'semua' ||
                (Array.isArray(anime.genres) && anime.genres.some((g) => String(g).toLowerCase() === genre));
            const matchStatus = !status || status === 'semua' ||
                String(anime.status || '').toLowerCase() === status;
            const matchYear = Number.isNaN(yearParam) || Number(anime.release_year) === yearParam;
            return matchQuery && matchGenre && matchStatus && matchYear;
        });

        res.json(filtered);
    } catch (error) {
        console.error('Error /api/anime:', error.message);
        res.status(error.statusCode || 500).json({
            status: 'error',
            message: error.message || 'Gagal mencari anime'
        });
    }
});

// Anime detail matching AnimeApiService.getAnimeDetail()
app.get('/api/anime/:id', async (req, res) => {
    if (!isValidParam(req.params.id)) {
        return res.status(400).json({ status: 'error', message: 'Parameter ID anime tidak valid' });
    }
    try {
        const animeId = req.params.id.trim();
        const catalog = await fetchCatalogFromSupabase();
        const found = catalog.find((a) => a.id === animeId);
        if (!found) {
            return res.status(404).json({ status: 'error', message: 'Anime tidak ditemukan' });
        }
        return res.json(found);
    } catch (error) {
        console.error('Error /api/anime/:id:', error.message);
        return res.status(error.statusCode || 500).json({
            status: 'error',
            message: error.message || 'Gagal memuat detail anime'
        });
    }
});

// Episode sources matching AnimeApiService.getEpisodeSources()
app.get('/api/episode/:id/sources', async (req, res) => {
    if (!isValidParam(req.params.id)) {
        return res.status(400).json({ status: 'error', message: 'Parameter ID episode tidak valid' });
    }
    try {
        const episodeId = req.params.id.trim();
        if (!isSupabaseConfigured) {
            return res.status(503).json({
                status: 'error',
                message: 'SUPABASE_URL dan SUPABASE_ANON_KEY belum dikonfigurasi.'
            });
        }
        const url = `${SUPABASE_URL}/rest/v1/episode_sources?episode_id=eq.${encodeURIComponent(episodeId)}&order=sort_order.asc&select=*`;
        const response = await httpClient.get(url, {
            headers: {
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
                Accept: 'application/json'
            }
        });
        return res.json(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
        console.error('Error /api/episode/:id/sources:', error.message);
        return res.status(error.statusCode || 500).json({
            status: 'error',
            message: error.message || 'Gagal memuat sumber video episode'
        });
    }
});

// Broadcast schedule matching AnimeApiService.getSchedule()
app.get('/api/schedule', async (_req, res) => {
    try {
        const catalog = await fetchCatalogFromSupabase();
        return res.json(buildSchedule(catalog));
    } catch (error) {
        console.error('Error /api/schedule:', error.message);
        return res.status(error.statusCode || 500).json({
            status: 'error',
            message: error.message || 'Gagal memuat jadwal tayang'
        });
    }
});

// Existing stream proxy route (preserved with AUTH_TOKEN guard and timeout)
app.get('/api/stream/:episodeId', async (req, res) => {
    if (!AUTH_TOKEN) {
        return res.status(503).json({
            status: 'error',
            message: 'AUTH_TOKEN belum dikonfigurasi di server.'
        });
    }

    if (!isValidParam(req.params.episodeId)) {
        return res.status(400).json({
            status: 'error',
            message: 'Parameter episodeId tidak valid.'
        });
    }

    try {
        const episodeId = req.params.episodeId.trim();

        // 1. Ambil Hash URL dari Anidesu
        const responseUrl = await httpClient.get(`https://api.anidesu.id/episodes/${encodeURIComponent(episodeId)}/url?quality=720p`, {
            headers: {
                authorization: AUTH_TOKEN,
                'x-app-build': '112',
                'User-Agent': 'Dart/3.12 (dart:io)'
            }
        });

        const mirror = responseUrl && responseUrl.data && responseUrl.data.data && responseUrl.data.data.mirror;
        if (!mirror || !mirror.url || !mirror.iv) {
            return res.status(502).json({ status: 'error', message: 'Respons mirror tidak valid' });
        }

        // 2. Resolve Hash ke Link Direct
        const responseResolve = await httpClient.post('https://api.anidesu.id/episodes/mirror-resolved', {
            url: mirror.url,
            iv: mirror.iv
        }, {
            headers: {
                authorization: AUTH_TOKEN,
                'x-app-build': '112',
                'User-Agent': 'Dart/3.12 (dart:io)'
            }
        });

        const streamUrl = responseResolve && responseResolve.data && responseResolve.data.data && responseResolve.data.data.url;
        if (!streamUrl) {
            return res.status(502).json({ status: 'error', message: 'URL stream tidak ditemukan' });
        }

        // 3. Kirim Hasil ke Frontend
        return res.json({
            status: 'success',
            stream_url: streamUrl
        });
    } catch (error) {
        console.error('Error /api/stream:', error.message);
        return res.status(500).json({ status: 'error', message: 'Gagal resolve video' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Proxy & Catalog API running on port ${PORT}`));
