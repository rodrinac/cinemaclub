# Cinema Club 🎬✨

> A cozy React Native (Expo) movie app with web support, powered by TMDB.

[![GitHub release](https://img.shields.io/github/v/release/rodrinac/cinemaclub)](https://github.com/rodrinac/cinemaclub/releases/latest)

Cinema Club keeps movie discovery fun and clean across web + mobile, while routing all TMDB access through a local API layer.

## App peek (live mobile captures)

<img src="showcase/screenshot_01.png" width="195" alt="Discover screen" /><img src="showcase/screenshot_02.png" width="195" alt="Search screen" /><img src="showcase/screenshot_03.png" width="195" alt="Movie detail screen" />

## Installation

```sh
npm install
```

## Development

```sh
# 1) Copy .env.template to .env and set TMDB_API_TOKEN
npm run api

# 2) In a second terminal, run Expo (web / iOS / Android)
npm start
```

The Expo app talks only to the Movies API proxy. The TMDB bearer token is read by that API from `.env` locally or a Cloudflare Worker secret in production, and it never gets embedded in the client app. By default, `npm run api` binds `127.0.0.1` (loopback only). For physical-device testing on your LAN, opt in explicitly with `HOST=0.0.0.0 npm run api` (or `HOST=<lan-ip> npm run api`) and set `EXPO_PUBLIC_MOVIES_API_URL` to your machine's LAN address, for example `http://192.168.1.10:3001/api`. Note that binding a non-loopback `HOST` exposes the unauthenticated proxy to the whole network.

The local API defaults to **no CORS headers** and **no in-memory rate limiting** on loopback; binding a non-loopback `HOST` automatically enables a default per-client rate limit (`20` req/s, burst `40`), overridable via `RATE_LIMIT_RPS` and `RATE_LIMIT_BURST`. If you want to exercise the web app from a different origin locally, set `CORS_ALLOW_ORIGIN` to that exact origin before starting `npm run api`.

## Movies API

`npm run api` starts a small local read-only API on `127.0.0.1:3001` (override with `HOST` and `PORT`). Production runs a Rust/WebAssembly Cloudflare Worker (`worker/`) using Workers AI for movie pitches and keeps the same `/api` contract by setting `EXPO_PUBLIC_MOVIES_API_URL` to `https://<worker-host>/api`. See [docs/cloudflare-worker-runbook.md](docs/cloudflare-worker-runbook.md).

- `GET /health`
- `GET /api/movies/now-playing`, `/api/movies/top-rated`, `/api/movies/upcoming`, `/api/movies/popular`
- `GET /api/movies/:id`, `/api/movies/:id/pitch`
- `GET /api/search/movies?query=...`
- `GET /api/genres`
- `GET /share/movie/:id?lang=...`
- compatibility aliases: `/api/movie/*`, `/api/search/movie`, `/api/genre/movie/list`

### EAS remote builds

- Local `.env` files are for local development only and are not uploaded to EAS Build.
- Remote EAS preview/production builds must set `EXPO_PUBLIC_MOVIES_API_URL` in the matching EAS environment.
- `EXPO_PUBLIC_MOVIES_API_URL` is public/plaintext because Expo embeds it in the client bundle.
- `TMDB_API_TOKEN` stays server-only and must never be exposed through `EXPO_PUBLIC_*`.
- The EAS pre-install guard fails remote preview/release builds when the public Movies API URL is missing, blank, localhost-style, or pointed at TMDB directly.
- Cloudflare Workers Builds deploys the Worker on each release commit via `npm run worker:deploy`.
- Production web releases run through `.github/workflows/deploy.yml`: it verifies the release and live Worker health/CORS, writes `MOVIES_API_URL` to the EAS `production` environment, runs `npm run build:web:production`, and deploys the generated `dist` export to Expo Hosting production.
- The GitHub `production` environment must include `EXPO_TOKEN` plus `MOVIES_API_URL` and `TMDB_PROXY_CORS_ALLOW_ORIGIN`.

```sh
eas env:set production --name EXPO_PUBLIC_MOVIES_API_URL --value https://<worker-host>/api --visibility plaintext --scope project
eas env:list --environment production
npm run build:web:production
npx eas deploy --environment production --prod
```

`npm run build:web:production` performs a clean web-only Expo export using the remote
`production` EAS environment. Deploy that newly generated `dist` with
`npx eas deploy --environment production --prod`. The `EXPO_PUBLIC_MOVIES_API_URL`
value must always be the deployed Cloudflare Worker URL ending in `/api`.
`npm run build:web` remains the local/CI export command.

### Example movie details response

Sample payload: `tests/e2e/fixtures/movie-details.example.json`

## Testing

```sh
npm run test
(cd worker && cargo test --locked)
npm run test:e2e:stub
npm run test:e2e:live
```

## Spider-Man universe banners

Banner visual references/inspirations used for this project:

- [Spider-Man: Into the Spider-Verse – Official posters (TMDB)](https://www.themoviedb.org/movie/324857-spider-man-into-the-spider-verse/images/posters)
- [Spider-Man: Across the Spider-Verse – Official posters (TMDB)](https://www.themoviedb.org/movie/569094-spider-man-across-the-spider-verse/images/posters)
- [Spider-Man: Beyond the Spider-Verse – Title/brand references (Sony Pictures)](https://www.sonypictures.com/movies/spidermanbeyondthespiderverse)

## Meta

José Inácio – [👨‍💻 @josersinacio](https://www.linkedin.com/in/josersinacio/)

Distributed under the MIT license. See `LICENSE` for more information.

## Contributing

1. Fork it (<https://github.com/rodrinac/cinemaclub/fork>)
2. Create your feature branch (`git checkout -b feature/fooBar`)
3. Commit your changes (`git commit -am 'Add some fooBar'`)
4. Push to the branch (`git push origin feature/fooBar`)
5. Create a new Pull Request
