# Vega Hindi Anime Providers (7 sites)

This ZIP is an overlay for the existing `vega-org/providers-template` repository.
It contains `manifest.json` and `providers/`. Extract these into the root of your
`thesynixpro/vega-provider` repository and choose **Replace** for manifest.json.

## Included providers
- HindiAnime: https://www.hindianime.site/
- HentaiCinema: https://anime.hentaicinema.com/
- HindiDubAnime: https://hindidubanime.com/homepage/
- AnimixStream: https://animixstream.com/
- HindiAnimeCom: https://hindi-anime.com/
- AnimaHD: https://animahd.com/
- TheOGPirateBot: https://theogpiratebot.online/

## Install / build
1. Extract the ZIP into the root of your cloned `vega-provider` template repository.
2. Keep the template's existing `package.json`, `build-bundled.js`, `provider-build-metadata.js`,
   `providers/types.ts`, and other root files.
3. Replace the existing `manifest.json` and merge the supplied `providers/` folder.
4. Delete the template's `providers/example/` folder if it still exists.
5. Run `npm install` and then `npm run build`.
6. Commit and push both `manifest.json` and `providers/` plus generated `dist/`.
7. In Vega, use the full repository URL:
   https://github.com/thesynixpro/vega-provider

## Important testing note
These are initial generic HTML scrapers, not verified production extractors. They use
common WordPress/anime-site patterns for listing, metadata, episodes and player URLs.
Some listed sites may use JavaScript rendering, anti-bot protection, custom APIs, or
non-standard page layouts; those require site-specific follow-up work. Stream extraction
can return iframe/player URLs rather than a directly playable media URL. Test each provider
with the template's `npm run test:provider` / `npm test` commands before publishing.

Icons use each site's domain-specific favicon endpoint (Google S2 favicon service), not
a custom logo file hosted by the site itself.
