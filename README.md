# Konvertor

Konvertor obrázkov, videa, zvuku a PDF pre iPhone. Všetko sa spracúva priamo v telefóne, nič sa neodosiela na server.

## Nasadenie na Cloudflare Pages
1. Cloudflare → Workers & Pages → Create → Pages → Connect to Git → vyber repozitár `konvertor`.
2. Framework preset: **None**, Build command: *(prázdne)*, Build output directory: `/`.
3. Save and Deploy. Každá zmena v repozitári sa nasadí automaticky.

## Pridanie na plochu iPhonu
Otvor adresu appky v Safari → Zdieľať → **Pridať na plochu**.

## Súbory
- `public/` – appka (index.html, share.html, ff/, lib/)
- `worker/index.js` – mini cloud (API)
- `ff/` – konvertor videa a zvuku (ffmpeg.wasm, rozdelený na 2 časti kvôli limitu 25 MB na súbor)
- `lib/` – knižnice (pdf.js, pdf-lib, JSZip, Mediabunny – kódovanie čipom telefónu)
- `sw.js`, `manifest.json` – offline režim a ikona na ploche

## Mini cloud (dočasné súbory)
- Worker `worker/index.js` + R2 úložisko `konvertor-cloud` (nastavené vo `wrangler.jsonc`).
- Nahrávať a mazať môže len ten, kto pozná tajný kľúč: Cloudflare → Workers & Pages → `konvertor` → Settings → Variables and Secrets → **Add** → typ *Secret*, názov `UPLOAD_KEY`, hodnota = tvoj kľúč.
- Balík môže mať heslo, platnosť (1 h – 30 dní alebo kým ho nezmažeš) a jednorazové stiahnutie. Vypršané balíky sa mažú raz denne.
- Odkaz na stiahnutie: `/s/<id>` – v počítači stiahneš všetko ako ZIP alebo po jednom.

