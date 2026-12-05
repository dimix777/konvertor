# Konvertor

Konvertor obrázkov, videa, zvuku a PDF pre iPhone. Všetko sa spracúva priamo v telefóne, nič sa neodosiela na server.

## Nasadenie na Cloudflare Pages
1. Cloudflare → Workers & Pages → Create → Pages → Connect to Git → vyber repozitár `konvertor`.
2. Framework preset: **None**, Build command: *(prázdne)*, Build output directory: `/`.
3. Save and Deploy. Každá zmena v repozitári sa nasadí automaticky.

## Pridanie na plochu iPhonu
Otvor adresu appky v Safari → Zdieľať → **Pridať na plochu**.

## Súbory
- `index.html` – celá appka
- `ff/` – konvertor videa a zvuku (ffmpeg.wasm, rozdelený na 2 časti kvôli limitu 25 MB na súbor)
- `lib/` – knižnice (pdf.js, pdf-lib, JSZip, Mediabunny – kódovanie čipom telefónu)
- `sw.js`, `manifest.json` – offline režim a ikona na ploche
