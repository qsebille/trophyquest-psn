# TrophyQuest PSN Fetcher

Minimal micro-service to **fetch PSN games & trophies** using [`psn-api`](https://www.npmjs.com/package/psn-api), and
store them in **PostgreSQL**.

This project is designed to be run locally or deployed as AWS Lambda functions.

## 🚀 Features

- **Fetcher**: Fetches the entire game and trophy history for a specific PSN profile.
- **Refresher**: Updates data for all profiles already present in the database, based on the latest earned trophies.
- **PostgreSQL Support**: Optimized data insertion (players, games, editions, trophy suites, earned trophies).
- **Cloud Ready**: Designed to work on AWS Lambda or locally.

## 🛠 Prerequisites

- **Node.js** (24 recommended, matching CI)
- **PostgreSQL** (accessible locally or remotely)
- **NPSSO Code**: Required for PSN authentication. You can obtain it by logging
  into [ca.account.sony.com](https://ca.account.sony.com/api/v1/ssocookie) and retrieving the `npsso` cookie value.

## ⚙️ Configuration

The project uses environment variables. Create a `.env` file at the project root:

```env
# PSN Authentication
NPSSO=your_npsso_code

# Database Configuration
PG_HOST=localhost
PG_PORT=5432
PG_DATABASE=trophyquest
PG_USER=your_user
PG_PASSWORD=your_password
PG_SSL=false

# Fetcher Configuration
PROFILE_NAME=your_psn_online_id
PLAYER_LIMIT=1
CONCURRENCY=5
```

| Variable                       | Description                                                                          |
|:-------------------------------|:-------------------------------------------------------------------------------------|
| `NPSSO`                        | Local PSN authentication only.                                                       |
| `PG_HOST`                      | PostgreSQL database host.                                                            |
| `PG_PORT`                      | Database port (e.g., 5432).                                                          |
| `PG_DATABASE`                  | Database name.                                                                       |
| `PG_USER`                      | PostgreSQL user.                                                                     |
| `PG_PASSWORD`                  | PostgreSQL password.                                                                 |
| `PG_SSL`                       | Enable SSL for PostgreSQL (`true`/`false`).                                          |
| `PROFILE_NAME`                 | PSN Online ID to be processed by the fetcher.                                        |
| `PLAYER_LIMIT`                 | Maximum number of players refreshed per invocation.                                  |
| `RECONCILIATION_INTERVAL_DAYS` | Days between complete inventories for a player (default `7`).                        |
| `RECONCILIATION_PLAYER_LIMIT`  | Maximum complete reconciliation attempts per invocation (default `1`, `0` disables). |
| `CONCURRENCY`                  | Number of concurrent requests allowed for the PSN API.                               |

## Played suite reconciliation

The scheduled refresher periodically compares a player's PSN trophy title list with TrophyQuest.
It removes a player-suite link only when the suite is missing from two consistent inventories
and the player has no earned trophies in the suite. A hidden suite can also be missing from the
list PSN shares with the collector. If the suite becomes visible again, a later inventory can restore the link.
An empty inventory for a player with known suites is treated as ambiguous. Failed inventory reads
are eligible for another reconciliation after one day, and the player stays in the regular refresh rotation.

Apply the web service's `009-psn-reconciliation` Liquibase changes before deploying the PSN Lambdas.
The PSN database role needs access to the new `psn.player` columns and `DELETE` on `psn.played_suite`.

## 📦 Installation

```bash
npm install
```

## 🏃 Usage

### Available Scripts

- **Build**: Compiles the TypeScript project into JavaScript.
  ```bash
  npm run build
  ```
- **Fetcher**: Runs the initial fetch for the profile defined in `PROFILE_NAME`.
  ```bash
  npm run start-fetcher
  ```
- **Refresher**: Updates existing profiles in the database.
  ```bash
  npm run start-refresher
  ```
- **Tests**: Runs unit tests.
  ```bash
  npm test
  ```

## ☁️ Deployment

The project includes handlers for AWS Lambda:

- **Fetcher**: `src/fetcher.ts` (handler: `handler`)
- **Refresher**: `src/refresher.ts` (handler: `handler`)

## 🏗 Project Structure

- `src/fetcher.ts`: Entry point for initial data fetching.
- `src/refresher.ts`: Entry point for incremental updates for all profiles in the database.
- `src/psn/`: Helpers for interacting with the PSN API.
- `src/postgres/`: Database insertion and selection logic.
- `src/models/`: TypeScript interfaces/models.
- `src/auth/`: PSN authentication logic.
- `src/config/`: Configuration and environment variable utilities.

## 📄 License

This project is licensed under the **ISC License**.

## NPSSO rotation

Both local commands load `.env` from the repository root. Unset any stale
exported `NPSSO` first because dotenv preserves existing environment variables.
With `AWS_LAMBDA_FUNCTION_NAME` set, both handlers ignore `NPSSO` and read
`/trophyquest/psn/npsso` in the Lambda region using `GetParameter` with
decryption. Only the SSM client is reused. Each invocation needing PSN
authenticates once, including a refresh with multiple players. Empty batches
and inactive import requests skip authentication. Read failures, missing or
blank values and failed PSN exchanges stop processing without a fallback.

On macOS, use Node.js 24 with dev dependencies, AWS CLI v2 and credentials
with `ssm:PutParameter` on the exact parameter ARN. Use a trusted terminal
with tracing, AWS CLI history and debug logging disabled.

```bash
export AWS_REGION=eu-west-3 AWS_PAGER=""
aws sts get-caller-identity
npm ci
./scripts/update-npsso.sh
```

Copy just the 64-character cookie value from the Sony link above when prompted
and press Enter. Clear the clipboard afterwards. The script checks the format
and exchanges the cookie for a PSN access code and tokens before writing a
Standard SecureString with `alias/aws/ssm`. It then atomically replaces the
ignored local `.env` (mode 0600), preserving other settings. If the AWS write
is unconfirmed, the local file stays unchanged. If local replacement fails
after AWS succeeds, rerun with the same valid value. Repeating the operation
may create another SSM version. No Lambda update or deployment is needed.
Restart local processes to reload the file.

## NPSSO migration and rollback

Use one Bash session in the PSN repository with AWS CLI v2, jq and GitHub CLI.
Prevent concurrent deployments and configuration updates during migration.
Keep the existing credentials valid until both functions are verified.

1. Apply the IAM changes as described in the infrastructure README. Each
   execution role needs only `ssm:GetParameter` for this change on
   `arn:aws:ssm:eu-west-3:<account-id>:parameter/trophyquest/psn/npsso`.
   Confirm the actual `prod` targets separately. The fetcher's `$LATEST`
   previously had a different NPSSO. Never use it to reconstruct production.

   ```bash
   export AWS_REGION=eu-west-3 AWS_PAGER=""
   set -o pipefail
   prod_version() {
     aws lambda get-alias --function-name "trophyquest-psn-$1" --name prod --query FunctionVersion --output text
   }
   old_fetcher=$(prod_version fetcher)
   old_refresher=$(prod_version refresher)
   printf 'Previous prod versions: fetcher=%s refresher=%s\n' "$old_fetcher" "$old_refresher"
   ```

2. Record both numbers for rollback. Run the rotation commands above with
   a valid NPSSO for the collector account before merging any PSN code.
3. With the reviewed PSN PR checked out, merge it into `main`. Its title must
   start with `feat: ` or `fix: `. The existing deploy workflow builds both
   Node.js 24 bundles, updates code, publishes versions and moves each alias
   in sequence. It preserves the configured runtimes. The fetcher was on
   deprecated Node.js 20 at review. Schedule its upgrade separately.

   ```bash
   gh pr merge --merge
   gh run list --workflow deploy.yml --limit 5
   ```

   Match the release to the merged PR, then run `gh run watch RUN_ID --exit-status`
   with that run's numeric ID. If deployment stops midway, inspect each alias.
4. Confirm both versions changed and carry the expected release tag. Check a
   real completed player import and a scheduled refresh with players on those
   versions. Verify player updates in PostgreSQL and check CloudWatch errors.
   A successful idle invocation does not exercise SSM. The following commands
   show only configuration metadata and recent success counts by version.

   ```bash
   for service in fetcher refresher; do
     fn="trophyquest-psn-$service"
     version=$(prod_version "$service")
     aws lambda get-function-configuration --function-name "$fn" --qualifier prod \
       --query '[FunctionName,Version,Description,State,Runtime]' --output text
     aws logs filter-log-events --log-group-name "/aws/lambda/$fn" \
       --start-time "$(( ($(date +%s) - 86400) * 1000 ))" --filter-pattern '"PSN" "Success"' \
       --query 'events[].logStreamName' --output json |
       jq --arg version "[$version]" '[.[] | select(contains($version))] | length'
   done
   ```

5. Only after both checks succeed, remove the legacy key from each `$LATEST`.
   Use an operator with Lambda configuration read/write access. The revision
   guard protects unrelated changes. Pipe the environment directly without
   displaying or saving it. Stop on any failure and check the revision.

   ```bash
   (
     set -euo pipefail
     for service in fetcher refresher; do
       fn="trophyquest-psn-$service"
       revision=$(aws lambda get-function-configuration --function-name "$fn" --query RevisionId --output text)
       aws lambda get-function-configuration --function-name "$fn" --output json |
         jq -e 'if .Environment.Error or (.Environment.Variables | type != "object")
                then error("Cannot read environment")
                else {Variables: (.Environment.Variables | del(.NPSSO))} end' |
         aws lambda update-function-configuration --function-name "$fn" --revision-id "$revision" \
           --environment file:///dev/stdin --query FunctionName --output text
       aws lambda wait function-updated-v2 --function-name "$fn"
       aws lambda get-function-configuration --function-name "$fn" --output json |
         jq -e '(.Environment.Error == null) and (.Environment.Variables | type == "object" and (has("NPSSO") | not))'
     done
   )
   ```

Published versions are immutable. The migration release can still contain the
old environment value and ignores it. Future releases inherit the cleaned
environment. After the rollback window, rotate the credential and retire old
versions according to retention rules. Check alias and event references first.

**Rollback.** For a credential problem, rerun rotation with a known valid NPSSO.
For a release problem, restore only affected aliases to their recorded versions
after verifying their embedded credentials still work. If those credentials
expired, fix SSM and roll forward. Leave SSM and IAM intact.

```bash
aws lambda update-alias --function-name trophyquest-psn-fetcher --name prod --function-version "${old_fetcher:?}"
aws lambda update-alias --function-name trophyquest-psn-refresher --name prod --function-version "${old_refresher:?}"
```

## Authentication metrics (CloudWatch alarm contract)

Both Lambda handlers write one newline-delimited Embedded Metric Format (EMF)
object to stdout per completed authentication attempt. No additional AWS API
call is required. Keep the JSON object at the log event root and verify EMF
extraction after deployment. Local runs and the rotation helper emit no metrics.

Namespace: `TrophyQuest/PSN`. Single dimension: `Service` (`psn-fetcher` or
`psn-refresher`). The following flags use Count, with 1 for true and 0 for false.

| Metric         | Meaning                                                                                                                     |
|----------------|-----------------------------------------------------------------------------------------------------------------------------|
| SsmFailure     | Parameter read failed, missing or blank. Published on every attempt.                                                        |
| PsnFailure     | Either PSN exchange failed. Published only after a successful SSM read.                                                     |
| PsnRejected    | Authorization returned HTTP 401 or an explicit access_denied/login_required redirect. This does not prove NPSSO expiration. |
| PsnUnavailable | Authorization returned 408, 429, 5xx, temporarily_unavailable or server_error, or a recognized transport failure occurred.  |
| PsnUnknown     | Other failures including ambiguous redirects and token responses without an access token.                                   |

The last three metrics share the sampling rules of PsnFailure. Exactly one
is 1 on PSN failure. All are 0 on success. The log-only Outcome field is
Success, a PSN category above, or SsmMissing, SsmEmpty, SsmDenied,
SsmUnavailable or SsmUnknown. No raw exceptions, tokens or player identifiers
are included. The authorize request mirrors psn-api 2.18.0 with manual redirect
handling and a 15-second timeout. Review it when upgrading psn-api. The SDK
token exchange hides HTTP status, so missing tokens do not imply rejection.

For alarms, use Maximum >= 1 per service for any SSM failure. For repeated
PSN failures, distinguish PsnRejected from PsnUnavailable and PsnUnknown.
Use Minimum >= 1 for two populated hourly refresher periods to detect two
periods with failures and no success. This is not an exact consecutive-call
counter. Retries can share a period. Treat missing samples as missing, never
as evidence of rejection or recovery. Idle imports, empty batches and hard
timeouts can produce no samples. Monitor Lambda invocations and errors
separately. SampleCount on PsnFailure counts completed PSN authentication
attempts, not refreshed players.

### NPSSO age alarms

The same authentication event includes `NpssoAgeDays` (unit `None`, same
namespace and Service dimension) on success and PSN failure. It measures
whole 24-hour periods since the existing decrypted GetParameter response's
LastModifiedDate, sampled at read time. A new version starts at zero.
Failed reads and absent, invalid or future dates omit the sample without
changing authentication behavior. There is no separate daily job.

For preventive reminders use Maximum >= 45 and >= 55 on hourly
`Service=psn-refresher` samples. Treat missing data as missing. A rotation
can leave the previous maximum in the current hour. Verify recovery with
a fresh sample. Rewriting the same cookie resets the age too. This measures
parameter age, not Sony cookie issuance, validity or expiration.
