const express = require('express');
const axios = require('axios');
const cors = require('cors');
const app = express();

app.use(cors());
app.use(express.json());

const AUTH_TOKEN = process.env.AUTH_TOKEN;

app.get('/api/stream/:episodeId', async (req, res) => {
    try {
        const { episodeId } = req.params;

        // 1. Ambil Hash URL dari Anidesu
        const responseUrl = await axios.get(`https://api.anidesu.id/episodes/${episodeId}/url?quality=720p`, {
            headers: { 
                'authorization': AUTH_TOKEN, 
                'x-app-build': '112',
                'User-Agent': 'Dart/3.12 (dart:io)'
            }
        });
        
        const { url, iv } = responseUrl.data.data.mirror;

        // 2. Resolve Hash ke Link Direct
        const responseResolve = await axios.post(`https://api.anidesu.id/episodes/mirror-resolved`, {
            url: url,
            iv: iv
        }, {
            headers: { 
                'authorization': AUTH_TOKEN, 
                'x-app-build': '112',
                'User-Agent': 'Dart/3.12 (dart:io)'
            }
        });

        // 3. Kirim Hasil ke Frontend
        res.json({
            status: "success",
            stream_url: responseResolve.data.data.url
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ status: "error", message: "Gagal resolve video" });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Proxy running on port ${PORT}`));
