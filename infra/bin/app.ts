import { App } from 'aws-cdk-lib';
import { GithubDeployStack } from '../lib/github-deploy-stack.ts';
import { HooksStack } from '../lib/hooks-stack.ts';

const app = new App();
const context = (name: string): string | undefined => app.node.tryGetContext(name) || undefined;

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
};
const stage = context('stage') ?? 'dev';

new HooksStack(app, `RossHooks-${stage}`, {
  env,
  stage,
  alertEmail: context('alertEmail'),
  monthlyBudgetUsd: Number(context('monthlyBudgetUsd') ?? 5),
  demoAppId: context('demoAppId'),
  llm: {
    provider: context('llmProvider') ?? 'none',
    model: context('llmModel'),
    baseUrl: context('llmBaseUrl'),
    apiKeyParameter: context('llmApiKeyParameter'),
  },
});

new GithubDeployStack(app, 'RossHooks-GithubDeploy', {
  env,
  subject: context('githubSubject')!,
});
