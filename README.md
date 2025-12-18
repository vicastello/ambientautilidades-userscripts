# Ambienta Userscripts (Tampermonkey)

## Estrutura
- `userscripts/shopee/` scripts Shopee
- `userscripts/mercado-livre/` scripts Mercado Livre
- `userscripts/magalu/` scripts Magalu
- `userscripts/_shared/` helpers compartilhados

## Instalação
1. Instale a extensão Tampermonkey
2. Abra o arquivo `.user.js` e copie/cole no Tampermonkey
3. Ajuste configurações pelo menu do script (quando existir)

## Regras
- Não commitar tokens/segredos no repo.
- Preferir `GM_setValue`/`GM_getValue` para configs locais.
- `@match` sempre o mais específico possível.
