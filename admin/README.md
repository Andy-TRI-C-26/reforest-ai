# REFOREST AI Admin

Admin dashboard preview, served separately from the public frontend at `http://localhost:3001` with Docker Compose.

The current dashboard uses sample data and browser-only state so the UI can be reviewed. It does not authenticate users or persist changes. Do not expose it to a network or enter real contributor data until admin authentication and protected backend endpoints are implemented.

Run locally with Docker:

```sh
docker compose up --build admin
```

Run the app outside Docker:

```sh
npm ci
npm run dev
```
