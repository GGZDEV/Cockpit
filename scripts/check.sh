#!/usr/bin/env bash
# Contrôle de Cockpit : syntaxe de tous les fichiers JavaScript suivis, la suite de tests, puis les alignements de l'interface.
# Lancé par Cockpit après chaque tâche, par le hook Stop (.claude/hooks/on-stop.sh) et par la CI. Pas de linter dans ce dépôt.
set -uo pipefail
cd "$(dirname "$0")/.."

echo "== Syntaxe (node --check)"
bad=0
while IFS= read -r f; do
  node --check "$f" >/dev/null 2>&1 || { node --check "$f" 2>&1 | head -n 8; echo "Syntaxe invalide : $f"; bad=1; }
done < <(git ls-files '*.js' '*.cjs' '*.mjs')
if [ "$bad" -ne 0 ]; then echo "check.sh : échec (syntaxe)"; exit 1; fi

echo "== Tests (npm test)"
out="$(mktemp)"; trap 'rm -f "$out"' EXIT
if npm test >"$out" 2>&1; then
  grep -E '^ℹ (tests|pass|fail) ' "$out"
  # CO-141 : alignements. Chaque page (téléphone, tablette, bureau) passe dans Chromium ; tout décalage, débordement ou
  # chevauchement absent de tests/fixtures/ui-align-baseline.json fait échouer. Sans Chromium (CI) : ignoré.
  echo "== Alignement (scripts/ui-audit.cjs)"
  node scripts/ui-audit.cjs; code=$?
  if [ "$code" -eq 1 ]; then echo "check.sh : échec (alignement)"; exit 1; fi
  if [ "$code" -ne 0 ]; then echo "Alignement : audit impossible (code $code), non bloquant."; fi
  echo "check.sh : OK"
  exit 0
fi
if grep -q '✖ failing tests' "$out"; then sed -n '/✖ failing tests/,$p' "$out" | head -n 150; else tail -n 60 "$out"; fi
grep -E '^ℹ (tests|pass|fail) ' "$out"
echo "check.sh : échec (tests)"
exit 1
