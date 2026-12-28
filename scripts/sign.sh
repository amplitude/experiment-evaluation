#!/usr/bin/env bash
set -euo pipefail

[[ "$MODE" == publish && "$GITHUB_RUN_ATTEMPT" == 1 && -z "${RECEIPT_RUN_ID:-}" ]]
[[ "$LANE" == evaluation-core || "$LANE" == all ]]
[[ "$FINGERPRINT" =~ ^[a-fA-F0-9]{40}$ && -n "$SIGNING_KEY" && -n "$SIGNING_PASSWORD" ]]
export -n SIGNING_KEY SIGNING_PASSWORD
mkdir signed
files=()
while read -r _ file; do
  cp "unsigned/$file" signed/
  files+=("$file")
done < validated.sha256
[[ ${#files[@]} == 21 ]]
cd signed
sha256sum -c ../validated.sha256

export GNUPGHOME
GNUPGHOME="$(mktemp -d)"
trap 'rm -rf -- "$GNUPGHOME"' EXIT
printf '%s\n' "$SIGNING_KEY" | gpg --batch --import
for file in "${files[@]}"; do
  printf '%s\n' "$SIGNING_PASSWORD" | gpg --batch --pinentry-mode loopback --passphrase-fd 0 \
    --local-user "$FINGERPRINT" --armor --detach-sign "$file"
  gpg --batch --status-fd 1 --verify "$file.asc" "$file" |
    awk -v key="$FINGERPRINT" '$2 == "VALIDSIG" && ($3 == toupper(key) || $NF == toupper(key)) { valid=1 } END { exit !valid }'
done
sha256sum "${files[@]}" "${files[@]/%/.asc}" > SHA256SUMS
echo "digest=$(sha256sum SHA256SUMS | cut -d ' ' -f1)" >> "$GITHUB_OUTPUT"
