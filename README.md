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
decryption. Each invocation needing PSN resolves one authorization payload,
including a refresh with multiple players. Empty batches and inactive imports
skip authentication. Missing or blank credentials stop processing. Local
commands and the rotation script always exchange the NPSSO directly and
never access the shared session. Only the script intentionally updates SSM.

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
| PsnFailure     | Either PSN exchange failed. Omitted for SSM and session storage failures.                                                     |
| PsnRejected    | Authorization returned HTTP 401 or an explicit access_denied/login_required redirect. This does not prove NPSSO expiration. |
| PsnUnavailable | Authorization returned 408, 429, 5xx, temporarily_unavailable or server_error, or a recognized transport failure occurred.  |
| PsnUnknown     | Other failures including ambiguous redirects and token responses without an access token.                                   |

The last three metrics share the sampling rules of PsnFailure. Exactly one
is 1 on PSN failure. All are 0 on success. The log-only Outcome field is
Success, a PSN category above, or SsmMissing, SsmEmpty, SsmDenied,
SsmUnavailable, SsmUnknown, OAuthStoreFailure or OAuthLockTimeout. No raw exceptions, tokens or player identifiers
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

## Scheduled player freshness

The refresher emits one additional EMF event per selected batch, including
empty batches and authentication failures. It uses `TrophyQuest/PSN` with
`Service=psn-refresher`. Local runs are silent for EMF. No player identifier,
credential or raw error is included in the event.

| Metric                                                                  | Interpretation                                                                           |
|-------------------------------------------------------------------------|------------------------------------------------------------------------------------------|
| PlayersSelected                                                         | Batch size before authentication                                                         |
| EmptyBatch                                                              | 1 for an empty selection (no authentication), otherwise 0                                |
| PlayersRefreshed                                                        | Committed synchronizations, including runs with no new trophies                          |
| PlayersSkipped                                                          | Concurrent changes prevented synchronization                                             |
| PlayersFailed                                                           | Player synchronization errors after authentication                                       |
| ReconciliationsSucceeded, ReconciliationsSkipped, ReconciliationsFailed | Subsets of the corresponding player counts, only when reconciliation budget was consumed |
| OldestEligiblePlayerAgeSeconds                                          | Maximum whole seconds since player.updated_at at selection, before any processing        |

Use Sum for counts and Maximum for age. The oldest players are selected
before reconciliation ordering and the limit always allows at least one.
Null, future and non-finite ages are ignored. No valid age means no age
sample. This gauges queue age only. Other writes, including failure tracking
if an update trigger changes updated_at, can affect it. Exact per-player
success age would require a dedicated persisted timestamp.

The log-only Outcome is EmptyBatch, AuthenticationFailed, AllSkipped,
Refreshed or PlayerFailures. AuthenticationFailed keeps the selection and
age but all processing counts are zero. PlayerFailures preserves partial
successes and the invocation still fails. Counts include retries and do not
represent unique players. Selection errors and hard timeouts may produce
no batch event. Missing data is not zero. Keep monitoring Lambda errors
and invocations independently.

In CloudWatch Logs Insights on the refresher log group, compare the latest
successful authentication and latest batch with committed work within the
selected time range. These are event times, not individual commit times.

```text
fields @timestamp, Service, PsnFailure, PlayersRefreshed
| filter Service = "psn-refresher" and (PsnFailure = 0 or PlayersRefreshed > 0)
| fields ispresent(PlayersRefreshed) as isRefreshBatch
| stats max(@timestamp) as latest by isRefreshBatch
```

The false group represents successful authentication and true represents
committed work. An absent group indicates no matching event in the window.

## Shared PSN OAuth session (Lambda only)

Provision the infrastructure first. Both handlers read the non-secret SSM
switch `/trophyquest/psn/oauth-mode` per active invocation. Missing or
`disabled` selects the original NPSSO flow. `refresher` enables the scheduled
worker alone. `enabled` enables both. A denied read or unexpected value fails
closed. Keep the NPSSO parameter readable even on cache hits. Its version
and modification time identify the credential generation, not its expiry.

The single `default` item in `trophyquest-prod-psn-oauth` holds the access and
refresh tokens, absolute deadlines, credential generation, revision and lease.
Never dump the item or include it in diagnostics. DynamoDB encrypts at rest.
Principals with GetItem can read the credentials. Restrict operator access.
The direct token adapter mirrors the distributed psn-api 2.18.0 mobile client
for HTTP status visibility. Recheck both grants on library upgrades.

Reuse access tokens with over six minutes left. Otherwise a conditional
75-second lease serializes refresh and bootstrap. Contenders back off for up
to 80 seconds. The lease covers three 15-second Sony calls plus bounded AWS
calls. Commit checks owner, deadline and revision. Recheck SSM before commit.
A change after the last read is picked up on the next invocation. An explicit
access-token rejection invalidates only that revision for the next invocation.
Private profiles and ambiguous errors never trigger invalidation.

Bootstrap on first use or manual rotation. Fall back to the NPSSO when the
refresh token has five minutes or less left or Sony returns HTTP 400 with
invalid_grant. Never retry a token POST within the same invocation on 429,
timeout, 5xx or malformed responses. A lost response or failed publication
after Sony consumes the refresh token may require the NPSSO on the next run.
The lease cannot make Sony and DynamoDB one transaction.

### Rollout and rollback

1. After approved infrastructure provisioning, deploy via the application CI/CD
   with the switch disabled. Check both prod aliases, runtime compatibility
   and existing metrics. Verify the backup NPSSO works before activation.
2. Set the switch to refresher. Check Initialized, CacheHit when applicable,
   and at least one Refreshed event plus successful nonempty batches.
3. Enable both workers, verify a real import, freshness and absence of repeated
   fallbacks. Monitor the shared Service=psn-oauth EMF stream. Outcomes are
   log fields, not separate paid metrics. A recovered fallback is a success.
4. To roll back, set the switch to disabled. In-flight invocations can finish.
   Verify the next active run. Rotate the NPSSO if rejected. Deploy the prior
   release through CI/CD if needed. Disabling does not erase the stored session.
   Rotate the NPSSO before re-enabling if the previous session is suspect.
