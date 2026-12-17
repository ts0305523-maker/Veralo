#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PACKAGE_FILE="$ROOT_DIR/backend/infra/packages.txt"

if [[ ! -f "$PACKAGE_FILE" ]]; then
  echo "Missing shared package list: $PACKAGE_FILE" >&2
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run bootstrap as root or through the platform's supported privileged execution." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
OCR_LANGS="${OCR_LANGS:-eng}"
IFS='+,' read -r -a LANG_CODES <<< "$OCR_LANGS"
declare -A ENABLED_LANGS=()
for lang in "${LANG_CODES[@]}"; do
  lang="${lang//_/-}"
  ENABLED_LANGS["$lang"]=1
done

filtered_packages="$(mktemp)"
while IFS= read -r package; do
  [[ -z "$package" || "$package" == \#* ]] && continue
  if [[ "$package" == "tesseract-ocr-osd" ]]; then
    echo "$package" >> "$filtered_packages"
  elif [[ "$package" =~ ^tesseract-ocr-(.+)$ ]]; then
    language="${BASH_REMATCH[1]}"
    [[ -n "${ENABLED_LANGS[$language]:-}" ]] && echo "$package" >> "$filtered_packages"
  else
    echo "$package" >> "$filtered_packages"
  fi
done < "$PACKAGE_FILE"

apt-get update
xargs -r apt-get install -y --no-install-recommends < "$filtered_packages"
rm -f "$filtered_packages"
apt-get clean
rm -rf /var/lib/apt/lists/*

mkdir -p /tmp/veralo /var/log/veralo /var/lib/clamav
chown -R "$(logname 2>/dev/null || echo root)":"$(logname 2>/dev/null || echo root)" /tmp/veralo /var/log/veralo
echo "Package bootstrap complete. Run scripts/daytona/egress-check.sh before starting the API."
