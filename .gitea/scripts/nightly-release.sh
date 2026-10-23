#!/usr/bin/env bash
# Release „nightly“ auf Gitea: anlegen, falls es fehlt, die eigenen Dateien ersetzen und den Release-Text setzen
# (übernommen von MeshUp, dort teilen sich mehrere Workflows ein Release).
#
#   nightly-release.sh <textdatei> <datei>…
#     textdatei  Markdown für den Release-Text
#     datei…     in dieser Reihenfolge hochladen (Update-Info zuletzt: Apps sehen eine neue Version erst, wenn die
#                Datei dazu schon liegt); gleichnamige Dateien eines früheren Laufs werden ersetzt
#
# Umgebung: TOKEN (secrets.GITEA_TOKEN) oder GH_TOKEN (github.token), API (…/api/v1/repos/<owner>/<repo>),
# SHA (Commit, nur beim ersten Anlegen des Releases).
set -euo pipefail

TEXT_FILE=$1
shift 1

AUTH_TOKEN="${TOKEN:-${GH_TOKEN:-}}"
if [ -z "$AUTH_TOKEN" ]; then
  echo "Kein API-Token verfügbar (weder secrets.GITEA_TOKEN noch github.token)." >&2
  exit 1
fi
if ! command -v jq >/dev/null; then
  (sudo apt-get update -qq && sudo apt-get install -y -qq jq) \
    || (apt-get update -qq && apt-get install -y -qq jq)
fi
AUTH=(-H "Authorization: token $AUTH_TOKEN")
release() { curl -s "${AUTH[@]}" "$API/releases/tags/nightly"; }

# 1) Release suchen bzw. anlegen.
REL=$(release)
REL_ID=$(jq -r '.id // empty' <<<"$REL")
if [ -z "$REL_ID" ]; then
  echo "Lege Release „nightly“ an"
  jq -n --arg target "${SHA:-main}" \
    '{tag_name:"nightly", name:"Nightly", body:"", target_commitish:$target, prerelease:true, draft:false}' \
    | curl -s -X POST "${AUTH[@]}" -H "Content-Type: application/json" -d @- "$API/releases" >/dev/null || true
  sleep 2
  REL=$(release)
  REL_ID=$(jq -r '.id // empty' <<<"$REL")
  if [ -z "$REL_ID" ]; then
    echo "FEHLER: Release „nightly“ ließ sich nicht anlegen." >&2
    exit 1
  fi
fi
echo "Nightly-Release #$REL_ID"

# 2) Eigene Dateien ersetzen.
for f in "$@"; do
  [ -s "$f" ] || { echo "FEHLER: $f fehlt." >&2; exit 1; }
  name=$(basename "$f")
  for old in $(jq -r --arg n "$name" '.assets[]? | select(.name == $n) | .id' <<<"$REL"); do
    curl -sSf -X DELETE "${AUTH[@]}" "$API/releases/$REL_ID/assets/$old" >/dev/null
  done
  curl -sSf -X POST "${AUTH[@]}" -F "attachment=@$f" "$API/releases/$REL_ID/assets?name=$name" >/dev/null
  echo "$name hochgeladen ($(wc -c <"$f" | tr -d ' ') Bytes)."
done

# 3) Release-Text.
jq -n --rawfile body "$TEXT_FILE" '{name: "Nightly", body: $body, prerelease: true}' \
  | curl -sSf -X PATCH "${AUTH[@]}" -H "Content-Type: application/json" -d @- "$API/releases/$REL_ID" >/dev/null
echo "Release-Text aktualisiert."
