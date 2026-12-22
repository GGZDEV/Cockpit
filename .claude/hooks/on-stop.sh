#!/usr/bin/env bash
# Hook Stop : avant que Claude ne s'arrête, scripts/check.sh doit passer. Un échec renvoie Claude au travail (exit 2, il lit stderr).
# Actif seulement dans les tâches lancées par Cockpit (COCKPIT_TASK=1) : vos sessions à la main ne sont pas ralenties.
# COCKPIT_STOP_RETRIES (0 à 2, réglage du projet dans Cockpit) borne les essais ; au-delà, Claude s'arrête et Cockpit tranche (Bloqué).
[ "${COCKPIT_TASK:-}" = "1" ] || exit 0
max="${COCKPIT_STOP_RETRIES:-2}"
case "$max" in 0|1|2) ;; *) max=2 ;; esac
[ "$max" -gt 0 ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
[ -f scripts/check.sh ] || exit 0
# Dossier propre et aucun commit absent de la branche principale (question, avis) : rien à vérifier. Au moindre doute, le check tourne.
if state="$(git status --porcelain 2>/dev/null)" && [ -z "$state" ]; then
  for main in main master; do git merge-base --is-ancestor HEAD "refs/heads/$main" 2>/dev/null && exit 0; done
fi
tries="$(git rev-parse --git-dir 2>/dev/null)/cockpit-check.tries"
n="$(cat "$tries" 2>/dev/null || echo 0)"
if out="$(timeout 540 bash scripts/check.sh 2>&1)"; then rm -f "$tries"; exit 0; fi
n=$((n + 1))
if [ "$n" -gt "$max" ]; then rm -f "$tries"; exit 0; fi
echo "$n" > "$tries"
printf '%s\n' "$out" | tail -n 80 >&2
echo "scripts/check.sh a échoué (essai $n sur $max) : corrige la cause, sans modifier le check ni les tests d'acceptation, puis termine." >&2
exit 2
