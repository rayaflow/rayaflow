# Rayaflow site

Source for the public landing page and live demo at **https://rayaflow-demo.pages.dev**.

Everything here is static: `index.html`, `style.css`, `app.js`, the brand assets, `robots.txt`,
`sitemap.xml` and the IndexNow key file. The demo calls the public API on the deployed Worker
(`https://rayaflow.mokhaledd12.workers.dev`) and runs the real `sdk.js` in snapshot mode, so there is
no build step and no server-side code in this folder.

## Deploy

Cloudflare Pages, project `rayaflow-demo`, uploaded straight from this folder:

```bash
npx wrangler pages deploy . --project-name rayaflow-demo --branch main
```

Run it from inside `site/`. The `main` branch deploy serves the production URL above; every deploy
also gets its own preview URL. There is no CI: deploying is a manual step.

## Files

| file | what it is |
| --- | --- |
| `index.html` | the page: Arabic RTL with an English section, JSON-LD, meta tags |
| `style.css` | all styles, no framework |
| `app.js` | the calculator, the flag toggles, and the live API panel |
| `favicon.svg`, `favicon.ico`, `favicon-16/32/48.png` | tab icon (green tile with the R) |
| `apple-touch-icon.png`, `mark-512.png` | home-screen icon, square mark |
| `rayaflow-lockup.svg` | the header lockup (mark + wordmark) |
| `og.png` | 1200x630 link-preview card |
| `robots.txt`, `sitemap.xml` | crawler rules and the single-URL sitemap |
| `a7f3c9d2e5b1486f9c0d2e7a4b6f8c13.txt` | IndexNow key (public by design) |

The brand name is written **Rayaflow** in Latin letters only. Arabic is used for the descriptive
copy, never for the name.
