#!/usr/bin/env bash
# scripts/release-beta.sh
#
# Empacota a extensão Volt e publica no beta.voltbr.com em um único comando.
#
# Fluxo:
#   1. Bump version (patch/minor/major) em extension/manifest.json + package.json
#   2. Build prod (aponta pra api.voltbr.com)
#   3. Zip o dist/ → site/downloads/volt-extension-v{V}.zip + volt-extension-latest.zip
#   4. Atualiza versão e tamanho no site/beta.html
#   5. Commit + push → Vercel auto-deploy do site
#
# Uso:
#   ./scripts/release-beta.sh                  # patch (default)
#   ./scripts/release-beta.sh patch            # 0.1.0 → 0.1.1
#   ./scripts/release-beta.sh minor            # 0.1.0 → 0.2.0
#   ./scripts/release-beta.sh major            # 0.1.0 → 1.0.0
#   ./scripts/release-beta.sh skip             # sem bump (republica versão atual)
#   ./scripts/release-beta.sh patch --dry-run  # simula sem commit/push

set -euo pipefail

# Cores
B='\033[1m'; R='\033[31m'; G='\033[32m'; Y='\033[33m'; D='\033[2m'; N='\033[0m'

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$REPO_ROOT/extension"
SITE_DIR="$REPO_ROOT/site"
DOWNLOADS_DIR="$SITE_DIR/downloads"

BUMP="${1:-patch}"
DRY_RUN=0
for arg in "$@"; do
  [[ "$arg" == "--dry-run" ]] && DRY_RUN=1
done

[[ "$BUMP" == "--dry-run" ]] && BUMP="patch"

case "$BUMP" in
  patch|minor|major|skip) ;;
  *) echo -e "${R}erro:${N} bump inválido '$BUMP'. Use: patch | minor | major | skip"; exit 1 ;;
esac

cd "$REPO_ROOT"

# ---------------------------------------------------------------------------
# Pré-checks
# ---------------------------------------------------------------------------
echo -e "${B}== pré-checks ==${N}"

if [[ -n "$(git status --porcelain extension/ site/ 2>&1)" ]]; then
  echo -e "${Y}aviso:${N} há mudanças não commitadas em extension/ ou site/. Commite antes ou continue assumindo que vão entrar no release commit."
  read -p "Continuar? [y/N] " -r REPLY
  [[ ! "$REPLY" =~ ^[Yy]$ ]] && { echo "abortado"; exit 1; }
fi

if [[ ! -d "$EXT_DIR/node_modules" ]]; then
  echo -e "${Y}aviso:${N} node_modules ausente em extension/. Rodando npm install..."
  (cd "$EXT_DIR" && npm install --silent)
fi

CURRENT=$(node -p "require('$EXT_DIR/manifest.json').version")
echo -e "  versão atual: ${B}$CURRENT${N}"

# ---------------------------------------------------------------------------
# Bump version
# ---------------------------------------------------------------------------
if [[ "$BUMP" == "skip" ]]; then
  NEW_VERSION="$CURRENT"
  echo -e "${B}== mantém versão $NEW_VERSION (skip) ==${N}"
else
  echo -e "${B}== bump $BUMP ==${N}"
  NEW_VERSION=$(node -e "
    const v = '$CURRENT'.split('.').map(Number);
    const t = '$BUMP';
    if (t === 'major') { v[0]++; v[1] = 0; v[2] = 0; }
    else if (t === 'minor') { v[1]++; v[2] = 0; }
    else { v[2]++; }
    console.log(v.join('.'));
  ")
  echo -e "  nova versão: ${G}$NEW_VERSION${N}"

  if [[ $DRY_RUN -eq 0 ]]; then
    # manifest.json
    node -e "
      const fs = require('fs');
      const p = '$EXT_DIR/manifest.json';
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      m.version = '$NEW_VERSION';
      fs.writeFileSync(p, JSON.stringify(m, null, 2) + '\n');
    "
    # package.json
    node -e "
      const fs = require('fs');
      const p = '$EXT_DIR/package.json';
      const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
      pkg.version = '$NEW_VERSION';
      fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');
    "
    echo -e "  ${D}✓ manifest.json + package.json atualizados${N}"
  else
    echo -e "  ${D}(dry-run: não escreveu arquivos)${N}"
  fi
fi

# ---------------------------------------------------------------------------
# Build prod
# ---------------------------------------------------------------------------
echo -e "${B}== build prod (api.voltbr.com) ==${N}"
(cd "$EXT_DIR" && npm run typecheck > /dev/null && npm run build:prod > /dev/null)
echo -e "  ${G}✓ typecheck + build:prod${N}"

# Verifica que a baseURL prod ficou embutida
if ! grep -q "https://api.voltbr.com" "$EXT_DIR/dist/assets/api-"*.js 2>/dev/null; then
  echo -e "${R}erro:${N} build não embutiu https://api.voltbr.com. Verifique extension/.env.production"
  exit 1
fi

# ---------------------------------------------------------------------------
# Zip
# ---------------------------------------------------------------------------
echo -e "${B}== zip ==${N}"
mkdir -p "$DOWNLOADS_DIR"

VERSIONED_ZIP="$DOWNLOADS_DIR/volt-extension-v${NEW_VERSION}.zip"
LATEST_ZIP="$DOWNLOADS_DIR/volt-extension-latest.zip"

if [[ $DRY_RUN -eq 0 ]]; then
  rm -f "$VERSIONED_ZIP" "$LATEST_ZIP"
  (cd "$EXT_DIR/dist" && zip -rq "$VERSIONED_ZIP" . -x "*.map")
  cp "$VERSIONED_ZIP" "$LATEST_ZIP"
  ZIP_SIZE_B=$(stat -f%z "$VERSIONED_ZIP" 2>/dev/null || stat -c%s "$VERSIONED_ZIP")
  ZIP_SIZE_KB=$(( (ZIP_SIZE_B + 1023) / 1024 ))
  echo -e "  ${G}✓ volt-extension-v${NEW_VERSION}.zip${N} (${ZIP_SIZE_KB} KB)"
else
  echo -e "  ${D}(dry-run: não criou zip)${N}"
  ZIP_SIZE_KB="?"
fi

# ---------------------------------------------------------------------------
# Atualiza site/beta.html (versão + tamanho + data)
# ---------------------------------------------------------------------------
echo -e "${B}== atualiza site/beta.html ==${N}"
TODAY=$(date +%Y-%m-%d)
BETA_HTML="$SITE_DIR/beta.html"

if [[ $DRY_RUN -eq 0 ]]; then
  # Substitui texto do botão (Baixar Volt vX.Y.Z (.zip · NN KB))
  # macOS sed precisa -i '' (sem sufixo backup)
  SED_INPLACE=( -i '' )
  [[ "$(uname)" != "Darwin" ]] && SED_INPLACE=( -i )

  sed "${SED_INPLACE[@]}" -E "s|Baixar Volt v[0-9]+\.[0-9]+\.[0-9]+ \(\.zip · [0-9?]+ KB\)|Baixar Volt v${NEW_VERSION} (.zip · ${ZIP_SIZE_KB} KB)|g" "$BETA_HTML"
  sed "${SED_INPLACE[@]}" -E "s|<code>20[0-9]{2}-[0-9]{2}-[0-9]{2}</code>|<code>${TODAY}</code>|g" "$BETA_HTML"
  # Badge no eyebrow ("⚡ Beta interna · versão v0.1.0")
  sed "${SED_INPLACE[@]}" -E "s|<span id=\"volt-version\">v[0-9]+\.[0-9]+\.[0-9]+</span>|<span id=\"volt-version\">v${NEW_VERSION}</span>|g" "$BETA_HTML"
  echo -e "  ${G}✓ versão + tamanho + data atualizados${N}"
else
  echo -e "  ${D}(dry-run: não tocou beta.html)${N}"
fi

# ---------------------------------------------------------------------------
# Commit + push
# ---------------------------------------------------------------------------
if [[ $DRY_RUN -eq 1 ]]; then
  echo -e "${Y}== dry-run, sem commit ==${N}"
  echo "  rodaria: git add extension/manifest.json extension/package.json site/beta.html site/downloads/"
  echo "  rodaria: git commit -m 'release(extension): v${NEW_VERSION} (beta)'"
  echo "  rodaria: git push origin main"
  exit 0
fi

echo -e "${B}== commit + push ==${N}"
git add extension/manifest.json extension/package.json site/beta.html site/downloads/

if git diff --staged --quiet; then
  echo -e "  ${Y}sem mudanças staged — pulando commit${N}"
else
  git commit -m "release(extension): v${NEW_VERSION} (beta)

Build prod aponta pra https://api.voltbr.com.
Disponível em https://beta.voltbr.com/beta.html

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>" > /dev/null
  echo -e "  ${G}✓ commit criado${N}"
  git push origin main 2>&1 | tail -1
  echo -e "  ${G}✓ push pra origin/main${N}"
fi

# ---------------------------------------------------------------------------
# Resumo
# ---------------------------------------------------------------------------
cat <<EOF

${B}== release v${NEW_VERSION} concluída ==${N}

  📦 Pacote local:  $VERSIONED_ZIP
  🌐 URL pública:   https://beta.voltbr.com/downloads/volt-extension-latest.zip
  📄 Página beta:   https://beta.voltbr.com/beta.html

  Vercel detecta o push e faz auto-deploy do site em ~30s.
  Pra ver o deploy: https://vercel.com/voltbrasil/volt-beta/deployments

EOF
