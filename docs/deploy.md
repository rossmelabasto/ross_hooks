# Deploying to AWS

This guide goes from no AWS account to a running `dev` stage, and back to nothing. It was followed on December 24, 2026 with a new account on the free plan, up to step 8. Deploying from GitHub and destroying everything have not been tried.

Everything runs in one region. The prices below are for `us-east-1`: check yours if it is another one.

## What gets created

| Stack                    | Contents                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `RossHooks-dev`          | DynamoDB table, 2 queues, 3 dead-letter queues, 5 Lambda functions, HTTP API, 6 log groups, 10 alarms, 1 dashboard, 1 budget (optional) |
| `RossHooks-GithubDeploy` | The role that lets GitHub Actions deploy without access keys (optional)                                                                 |
| `CDKToolkit`             | Created by `cdk bootstrap`: a bucket for the code, an empty image repository, and the roles CDK deploys with                            |

There is no VPC, NAT gateway, provisioned capacity or KMS key, so nothing is billed by the hour.

The `dev` stage deletes its data when it is destroyed. Any other stage, like `prod`, keeps the table and the logs, and the table refuses to be deleted.

## 1. Create the account

Sign up at <https://aws.amazon.com/free/> with an email you will keep.

Accounts created since July 15, 2025 choose between two plans. Both start with 100 USD in credits, and up to 100 USD more for completing activities.

- **Free plan**: nothing is charged. It ends after 6 months or when the credits run out, whichever comes first. Then the account closes, and its contents are deleted 90 days later unless it is upgraded.
- **Paid plan**: the same credits, and normal prices once they are used. The account does not close by itself.

The free plan is the safe choice to try this. Upgrade before the 6 months end if the demo has to stay online.

## 2. Sign in from the terminal

Install the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), version 2.32 or newer. Do not create access keys: `aws login` gets temporary credentials from the browser.

```bash
aws login --region <your region>
aws sts get-caller-identity
export AWS_REGION=<your region>
```

What comes before depends on how the account was created:

- **With Google, GitHub or another provider** (the new experience, organized in projects): nothing else to do. AWS manages your permissions and assigns one region, which you can see in **AWS Settings**. Everything has to live there. Turn on two-step verification in the account you signed in with, because it now opens AWS too.
- **With an email and a root user**: add MFA to root and do not create access keys for it. Then create an IAM user with console access, MFA, and the policies `AdministratorAccess` and `SignInLocalDevelopmentAccess`, and use only that one. IAM Identity Center is better for teams, but it moves a free plan to the paid plan.

The session lasts up to 12 hours. If a tool does not understand it, hand it the temporary credentials:

```bash
eval "$(aws configure export-credentials --format env)"
```

## 3. Check the limits

A new account may run only 10 functions at a time. That is enough for a demo, but a burst can make the API answer 503 for a moment. Ask for more, for free:

```bash
aws service-quotas request-service-quota-increase --service-code lambda --quota-code L-B99A9384 --desired-value 1000
```

## 4. Bootstrap

Once per account and region:

```bash
pnpm install
pnpm --filter @ross-hooks/infra exec cdk bootstrap "aws://$(aws sts get-caller-identity --query Account --output text)/$AWS_REGION"
```

## 5. Deploy the dev stage

See what would be created, then create it:

```bash
pnpm --filter @ross-hooks/infra run diff RossHooks-dev -c alertEmail=you@example.com
pnpm --filter @ross-hooks/infra run deploy RossHooks-dev -c alertEmail=you@example.com
```

Write `run deploy`: a plain `pnpm deploy` is a different, built-in command.

CDK lists the permissions it is about to create and asks for confirmation. At the end it prints `ApiUrl` and `TableName`. SNS sends an email with a link to confirm the alerts: until you open it, alarms notify nobody.

Pass the same `-c` options every time. A deploy without `alertEmail` removes the subscription and the budget.

| Option (`-c name=value`) | Default | Meaning                                               |
| ------------------------ | ------- | ----------------------------------------------------- |
| `stage`                  | `dev`   | Part of the stack name. `dev` is disposable           |
| `alertEmail`             | none    | Receives alarms and budget emails                     |
| `monthlyBudgetUsd`       | `5`     | Budget for the whole account                          |
| `demoAppId`              | none    | Publishes sample events to that app                   |
| `llmProvider`            | `none`  | `openai_compatible` turns the model on                |
| `llmModel`, `llmBaseUrl` | none    | Required with a provider                              |
| `llmApiKeyParameter`     | none    | Name of the SSM parameter that holds the provider key |

Diagnoses work without a model. To add one, save its key first. This keeps it out of the shell history, the repository and the template:

```bash
read -rs LLM_KEY
aws ssm put-parameter --name /ross-hooks/llm-key --type SecureString --value "$LLM_KEY"
unset LLM_KEY
```

## 6. Create an app

There is no public sign-up. Whoever can write to the table creates the apps:

```bash
export API_URL=https://...        # ApiUrl, without the final slash
export TABLE_NAME=...             # TableName
pnpm admin create-app "My app"
export API_KEY=rhk_...            # shown only once
```

If you followed the local setup before, make sure that `DYNAMODB_ENDPOINT` is not set.

## 7. Smoke test

You need a public HTTPS address that receives webhooks. A request inspector is enough.

```bash
curl -s "$API_URL/health"

curl -s "$API_URL/v1/endpoints" -H "authorization: Bearer $API_KEY" \
  -H 'content-type: application/json' -d '{"url":"https://receiver.example.com/hook"}'

curl -s "$API_URL/v1/events" -H "authorization: Bearer $API_KEY" \
  -H 'idempotency-key: smoke-1' \
  -H 'content-type: application/json' -d '{"type":"invoice.paid","data":{"amount":10}}'

curl -s "$API_URL/v1/events/<event id>" -H "authorization: Bearer $API_KEY"
```

1. `/health` answers `{"ok":true}`.
2. The event answers 202. Sending it again answers 200 with `"duplicate":true` and the same id.
3. The receiver gets one request with `webhook-id`, `webhook-timestamp` and `webhook-signature`.
4. The last call shows the delivery as `delivered` with one attempt. If it is still `scheduled`, look at the `ross-hooks-dev` dashboard in CloudWatch, then at the logs of `Dispatcher` and `Deliver`.

## 8. Publish the dashboard as a demo

Visitors see a sample app without signing in. They get in with a read-only key that stays on the server, and the API refuses any change made with it.

1. Create the sample app, for the address where the dashboard will be:

   ```bash
   pnpm admin create-demo https://hooks.example.com
   ```

2. Host `apps/dashboard` on any platform that runs Next.js. On Vercel, set the root directory to `apps/dashboard` and two variables for production. The second one is a secret:

   | Variable         | Value                             |
   | ---------------- | --------------------------------- |
   | `HOOKS_API_URL`  | `ApiUrl`, without the final slash |
   | `HOOKS_DEMO_KEY` | The read-only key from step 1     |

3. Fill it once, then deploy the stack again so that it gets a new event every 20 minutes:

   ```bash
   pnpm admin run-demo <demo app id>
   pnpm --filter @ross-hooks/infra run deploy RossHooks-dev -c alertEmail=you@example.com -c demoAppId=<demo app id>
   ```

Two of the sample receivers always fail. Their deliveries reach **Failed** after about nine hours, when the retries run out.

The dashboard server shares each answer of the API between all visitors for 10 seconds, so the cost does not grow with the number of open tabs.

## 9. Deploy from GitHub

GitHub signs a token that says which repository and branch a workflow runs on. AWS exchanges it for one hour of credentials, so there is no key to store or leak.

1. Check that the subject in `infra/cdk.json` (`githubSubject`) starts with the prefix of the repository:

   ```bash
   gh api repos/rossmelabasto/ross_hooks/actions/oidc/customization/sub --jq .sub_claim_prefix
   ```

   Repositories created after July 15, 2026 have their numeric ids in it. Most examples online use the older format without ids, which AWS would reject here.

2. Create the role and tell the workflow about it. These are identifiers, not secrets:

   ```bash
   pnpm --filter @ross-hooks/infra run deploy RossHooks-GithubDeploy
   gh variable set AWS_DEPLOY_ROLE_ARN --body "<DeployRoleArn>"
   gh variable set ALERT_EMAIL --body "you@example.com"
   gh variable set DEMO_APP_ID --body "<demo app id>"   # only with the demo
   ```

3. Run it with `gh workflow run deploy.yml -f stage=dev`.

On an account of the new experience, a policy of AWS may refuse sign-ins that come from GitHub. This was not tried.

If the account already has a provider for `token.actions.githubusercontent.com`, the stack fails: AWS allows one per account.

The role can only assume the CDK bootstrap roles, but those let CloudFormation create anything, so whoever can push to `main` can control the account. Protect that branch. For an account with more in it, bootstrap with `--cloudformation-execution-policies` and a narrower policy.

## Updating from a version without the hourly check

Apps created before it are not in the list that it reads. After deploying, run this once for each one:

```bash
pnpm admin index-app <app id>
```

## When an alarm fires

| Alarm                   | What happened                                                                                      | What to do                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeliveriesDeadLetters` | A message failed 5 times inside our code. Receivers that fail do not end up here, they are retried | Fix the cause, then use **Start DLQ redrive** in the SQS console. It is safe: messages that are no longer current are dropped                                                                                                                                                                                                  |
| `DiagnosesDeadLetters`  | The same, for diagnoses                                                                            | The same                                                                                                                                                                                                                                                                                                                       |
| `StreamBehind`          | The dispatcher has been failing for 5 minutes, or cannot keep up                                   | Read its logs. Nothing is lost while it recovers within the hour                                                                                                                                                                                                                                                               |
| `StreamDeadLetters`     | The dispatcher gave up on some changes after an hour                                               | The affected events are still in the table. Fix the cause within 24 hours and the hourly check creates the missing deliveries and restarts the ones without a message. `pnpm admin reconcile <app id>` does it at once. If the message comes from the `Reconcile` function, the check itself failed three times: read its logs |
| `DeliveriesBehind`      | A message has waited for 30 minutes. Retries wait 15 at most                                       | Look for throttling. A new account may only allow a few concurrent executions: ask for more in Service Quotas                                                                                                                                                                                                                  |
| `*Errors`               | A function crashed or ran out of time                                                              | Read its logs                                                                                                                                                                                                                                                                                                                  |
| `ApiServerErrors`       | The API answered with a 5xx                                                                        | The answer has a `requestId`: search for it in the logs                                                                                                                                                                                                                                                                        |

## What it costs

Prices for `us-east-1`, checked on December 24, 2026. The quantities are estimates, not measurements.

| Service                                                                    | Price                                                                                                | Free every month                                |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [Lambda](https://aws.amazon.com/lambda/pricing/)                           | 0.20 USD per million requests, 0.0000133334 USD per GB-second on Arm                                 | 1 million requests and 400,000 GB-seconds       |
| [DynamoDB on-demand](https://aws.amazon.com/dynamodb/pricing/on-demand/)   | 0.625 USD per million writes, 0.125 USD per million reads, 0.20 USD per GB of point-in-time recovery | 25 GB of storage. Reads of the stream by Lambda |
| [SQS](https://aws.amazon.com/sqs/pricing/)                                 | 0.40 USD per million requests, plus a surcharge for messages of fair queues                          | 1 million requests                              |
| [HTTP API](https://aws.amazon.com/api-gateway/pricing/)                    | 1.00 USD per million requests                                                                        | Nothing for new accounts, only credits          |
| [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)                   | 0.50 USD per GB of logs, 0.10 USD per alarm                                                          | 5 GB of logs, 10 alarms, 3 dashboards           |
| [Budgets](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/) | Free without actions                                                                                 |                                                 |

The price tables on the SQS and Lambda pages could not be read automatically. The SQS price and the Arm rate come from secondary sources and an example on the page, so confirm both in the [pricing calculator](https://calculator.aws/).

**Doing nothing.** Lambda polls each queue all the time and SQS charges for those requests. With 5 pollers and 20-second polls:

```
2 queues x 5 pollers x 3 polls per minute x 43,200 minutes = 1,296,000 requests
(1,296,000 - 1,000,000 free) x 0.40 / 1,000,000            = 0.12 USD
```

**10,000 events a month**, with an idempotency key, one endpoint, items under 1 KB and success at the first try:

| Step                                                      | Writes |
| --------------------------------------------------------- | ------ |
| Event and idempotency key, one transaction (double price) | 4      |
| Event in `gsi1`                                           | 1      |
| Delivery                                                  | 1      |
| Endpoint count on the event, and in `gsi1`                | 2      |
| Claim                                                     | 1      |
| Attempt and result, one transaction                       | 4      |
| Hourly counters                                           | 3      |
| **Total**                                                 | **16** |

```
DynamoDB writes   10,000 x 16 = 160,000 x 0.625 / 1,000,000     = 0.10
DynamoDB reads    10,000 x 2.5 = 25,000 x 0.125 / 1,000,000     = 0.00
HTTP API          10,000 x 1.00 / 1,000,000                     = 0.01
SQS               (1,296,000 + 30,000 - 1,000,000) x 0.40 / 1M  = 0.13
Lambda            50,000 requests, under 10,000 GB-seconds      = 0.00
Logs, storage, recovery and the bootstrap bucket, under         = 0.02
                                                          total ~ 0.26 USD
```

What would change this:

- **A second stage** adds 10 alarms (1.00 USD) and its own polling (0.52 USD) every month, because the free amounts are per account.
- **Abuse.** The API accepts 20 requests per second. Kept up for a whole month that is 52 million requests: 52 USD of API Gateway plus about 10 USD of Lambda requests, even if they are all rejected. The budget email is the warning.

The rules about new accounts come from [Choosing a plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html), checked on the same day.

## Destroy everything

```bash
pnpm --filter @ross-hooks/infra exec cdk destroy RossHooks-dev
pnpm --filter @ross-hooks/infra exec cdk destroy RossHooks-GithubDeploy
gh variable delete AWS_DEPLOY_ROLE_ARN
aws ssm delete-parameter --name /ross-hooks/llm-key   # only if you created it
```

A stage other than `dev` leaves its table and log groups behind. To delete them, turn off deletion protection on the table and remove them by hand.

To remove the bootstrap as well, empty the `cdk-hnb659fds-assets-<account>-<region>` bucket in the S3 console, with **Show versions** on, and delete it. Then delete the `CDKToolkit` stack in CloudFormation.

Two days later, check in **Billing > Bills** that nothing new appears. If you do not need the account, close it in **Account**.
