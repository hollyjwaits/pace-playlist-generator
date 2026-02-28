require('dotenv').config();

const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI || 'http://localhost:8888/callback';
const PORT = 8888;

// Single-user in-memory token store (fine for local use)
let tokenStore = { accessToken: null, refreshToken: null, expiresAt: null };
let oauthState = null;

const SCOPES = [
  'playlist-modify-public',
  'playlist-modify-private',
  'user-read-private',
  'user-read-email',
  'user-library-read',
].join(' ');

// ─── Auth routes ────────────────────────────────────────────────────────────

app.get('/login', (req, res) => {
  oauthState = crypto.randomBytes(16).toString('hex');
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    state: oauthState,
    scope: SCOPES,
  });
  res.redirect(`https://accounts.spotify.com/authorize?${params}`);
});

app.get('/callback', async (req, res) => {
  const { code, state, error } = req.query;

  if (error || state !== oauthState) {
    return res.redirect('/?error=auth_failed');
  }

  try {
    const response = await axios.post(
      'https://accounts.spotify.com/api/token',
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
      }),
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token, refresh_token, expires_in } = response.data;
    tokenStore = {
      accessToken: access_token,
      refreshToken: refresh_token,
      expiresAt: Date.now() + expires_in * 1000,
    };

    res.redirect('/?auth=success');
  } catch (err) {
    console.error('Token exchange error:', err.response?.data || err.message);
    res.redirect('/?error=token_failed');
  }
});

app.get('/api/logout', (req, res) => {
  tokenStore = { accessToken: null, refreshToken: null, expiresAt: null };
  res.json({ success: true });
});

app.get('/api/auth-status', (req, res) => {
  res.json({ authenticated: !!tokenStore.accessToken });
});

// ─── Token refresh helper ────────────────────────────────────────────────────

async function getValidToken() {
  if (!tokenStore.accessToken) return null;

  // Refresh if expiring within 60 seconds
  if (Date.now() > tokenStore.expiresAt - 60_000) {
    try {
      const response = await axios.post(
        'https://accounts.spotify.com/api/token',
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokenStore.refreshToken,
        }),
        {
          headers: {
            Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        }
      );
      tokenStore.accessToken = response.data.access_token;
      tokenStore.expiresAt = Date.now() + response.data.expires_in * 1000;
    } catch (err) {
      tokenStore = { accessToken: null, refreshToken: null, expiresAt: null };
      return null;
    }
  }

  return tokenStore.accessToken;
}

// ─── Library helpers ─────────────────────────────────────────────────────────

// Fetch up to `max` saved/liked tracks from the user's library
async function fetchLibraryTracks(token, max = 200) {
  const tracks = [];
  let url = 'https://api.spotify.com/v1/me/tracks?limit=50';

  while (url && tracks.length < max) {
    const res = await axios.get(url, { headers: { Authorization: `Bearer ${token}` } });
    for (const item of res.data.items) {
      if (item.track) tracks.push(item.track);
    }
    url = tracks.length < max ? res.data.next : null;
  }

  return tracks.slice(0, max);
}

// Fetch audio features (tempo, energy, etc.) for an array of track IDs
// Batches requests at 100 IDs each (Spotify API limit)
async function getAudioFeatures(token, trackIds) {
  const features = [];
  for (let i = 0; i < trackIds.length; i += 100) {
    const batch = trackIds.slice(i, i + 100);
    const res = await axios.get('https://api.spotify.com/v1/audio-features', {
      headers: { Authorization: `Bearer ${token}` },
      params: { ids: batch.join(',') },
    });
    features.push(...(res.data.audio_features || []));
  }
  return features;
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function formatTrack(t, fromLibrary) {
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artist: t.artists.map((a) => a.name).join(', '),
    album: t.album.name,
    image: t.album.images[1]?.url || t.album.images[0]?.url || null,
    previewUrl: t.preview_url,
    fromLibrary,
  };
}

// ─── Playlist creation ───────────────────────────────────────────────────────

app.post('/api/create-playlist', async (req, res) => {
  const token = await getValidToken();
  if (!token) return res.status(401).json({ error: 'Not authenticated' });

  // bpm and paceLabel are computed client-side; trackCount comes from duration selection
  const {
    bpm,
    paceLabel,
    playlistName,
    genres = ['pop', 'hip-hop', 'work-out'],
    trackCount = 13,
  } = req.body;

  if (!bpm) return res.status(400).json({ error: 'BPM is required' });

  const tolerance = 5;

  try {
    // ── Step 1: Search user's saved library for BPM matches ──────────────────
    let libraryMatches = [];
    try {
      const libraryTracks = await fetchLibraryTracks(token, 200);
      if (libraryTracks.length > 0) {
        const features = await getAudioFeatures(token, libraryTracks.map((t) => t.id));
        const matched = libraryTracks
          .filter((_, i) => {
            const f = features[i];
            return f && Math.abs(f.tempo - bpm) <= tolerance;
          })
          .map((t) => formatTrack(t, true));

        // Shuffle so repeated calls (incl. "Shuffle New Playlist") vary
        libraryMatches = shuffleArray(matched).slice(0, trackCount);
      }
    } catch (libErr) {
      // Library search is best-effort; fall through to recommendations only
      console.warn('Library search skipped:', libErr.response?.data?.error?.message || libErr.message);
    }

    // ── Step 2: Fill remaining spots with recommendations ────────────────────
    const needed = trackCount - libraryMatches.length;
    let recommendedTracks = [];

    if (needed > 0) {
      const libraryIds = new Set(libraryMatches.map((t) => t.id));
      const recsResponse = await axios.get('https://api.spotify.com/v1/recommendations', {
        headers: { Authorization: `Bearer ${token}` },
        params: {
          seed_genres: genres.slice(0, 5).join(','),
          target_tempo: bpm,
          min_tempo: bpm - tolerance,
          max_tempo: bpm + tolerance,
          target_energy: 0.8,
          min_energy: 0.5,
          limit: needed + 10, // fetch extras to cover deduplication loss
        },
      });

      recommendedTracks = recsResponse.data.tracks
        .filter((t) => !libraryIds.has(t.id))
        .slice(0, needed)
        .map((t) => formatTrack(t, false));
    }

    // ── Step 3: Combine — library matches first, then recommendations ─────────
    const allTracks = [...libraryMatches, ...recommendedTracks];
    if (allTracks.length === 0) {
      return res.status(404).json({ error: 'No tracks found for this tempo. Try different genres.' });
    }

    // ── Step 4: Create playlist and add tracks ────────────────────────────────
    const profileResponse = await axios.get('https://api.spotify.com/v1/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const userId = profileResponse.data.id;

    const label = paceLabel || `${bpm} BPM`;
    const name = playlistName?.trim() || `${label} Run — ${bpm} BPM`;
    const playlistResponse = await axios.post(
      `https://api.spotify.com/v1/users/${userId}/playlists`,
      {
        name,
        description: `Songs at ~${bpm} BPM for a ${label} running pace. Generated by Pace Playlist.`,
        public: false,
      },
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
    );

    const playlistId = playlistResponse.data.id;
    const playlistUrl = playlistResponse.data.external_urls.spotify;

    await axios.post(
      `https://api.spotify.com/v1/playlists/${playlistId}/tracks`,
      { uris: allTracks.map((t) => t.uri) },
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
    );

    res.json({
      bpm,
      playlistUrl,
      playlistName: name,
      libraryCount: libraryMatches.length,
      recommendedCount: recommendedTracks.length,
      tracks: allTracks.map(({ uri, ...rest }) => rest),
    });
  } catch (err) {
    console.error('Playlist creation error:', err.response?.data || err.message);
    res.status(500).json({
      error: 'Failed to create playlist',
      details: err.response?.data?.error?.message || err.message,
    });
  }
});

app.listen(PORT, () => {
  console.log(`\n  Pace Playlist running at http://localhost:${PORT}\n`);
});
