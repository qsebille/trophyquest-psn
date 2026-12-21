#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

region=${AWS_REGION:-eu-west-3}
parameter=/trophyquest/psn/npsso
fail() { echo "$1" >&2; exit 1; }

for tool in pbpaste node aws; do
    command -v "$tool" >/dev/null || fail "Missing command: $tool"
done

read -r -p "Copy only the new NPSSO to the clipboard, then press Enter. " _
[[ ! -L .env && ( ! -e .env || -f .env ) ]] || fail "Expected a regular .env file."
workdir=$(mktemp -d ./.rotation.XXXXXX)
trap 'rm -f "$workdir/.env"; rmdir "$workdir"' EXIT
trap 'exit 1' HUP INT TERM

# Keep credentials off the command line. Stage the local change on the same filesystem.
if ! secret=$(pbpaste | node --import tsx --input-type=module -e '
    import {readFileSync, writeFileSync, existsSync} from "node:fs";
    import {getAuthorizationPayload} from "./src/psn/auth.ts";
    const value = readFileSync(0, "utf8").trim();
    if (!/^[A-Za-z0-9_-]{64}$/.test(value)) {
        console.error("Expected a 64-character NPSSO.");
        process.exit(1);
    }
    await getAuthorizationPayload(value);
    const previous = existsSync(".env") ? readFileSync(".env", "utf8") : "";
    const line = "NPSSO=" + value;
    const key = /^[ \t]*(?:export[ \t]+)?NPSSO(?:[ \t]*=|:[ \t]+).*$/gm;
    const updated = key.test(previous)
        ? previous.replace(key, line)
        : previous + (previous && !previous.endsWith("\n") ? "\n" : "") + line + "\n";
    writeFileSync(process.argv[1], updated, {flag: "wx", mode: 0o600});
    process.stdout.write(value);
' "$workdir/.env"); then
    fail "Validation or local preparation failed. SSM and .env unchanged."
fi
echo "NPSSO format and PSN authentication verified."

if ! printf '%s' "$secret" | aws ssm put-parameter \
    --region "$region" --name "$parameter" --type SecureString \
    --tier Standard --key-id alias/aws/ssm --overwrite \
    --value file:///dev/stdin --no-cli-pager >/dev/null 2>&1; then
    fail "SSM write unconfirmed in $region. Check AWS credentials and permissions. .env unchanged."
fi
unset secret
echo "SSM updated: $parameter ($region, Standard SecureString)."
mv -f "$workdir/.env" .env || fail "SSM updated, but local replacement failed. Run again."
echo "Local .env updated. No Lambda changes requested."
