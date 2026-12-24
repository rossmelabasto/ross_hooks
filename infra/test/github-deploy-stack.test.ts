import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { expect, it } from 'vitest';
import cdkJson from '../cdk.json' with { type: 'json' };
import { GithubDeployStack } from '../lib/github-deploy-stack.ts';

const subject = cdkJson.context.githubSubject;
const template = Template.fromStack(
  new GithubDeployStack(new App(), 'Test', { env: { region: 'us-east-1' }, subject }),
);

it('trusts only the main branch of this repository', () => {
  expect(subject).toMatch(/^repo:rossmelabasto@\d+\/ross_hooks@\d+:ref:refs\/heads\/main$/);
  template.hasResourceProperties('AWS::IAM::Role', {
    AssumeRolePolicyDocument: {
      Statement: [
        Match.objectLike({
          Action: 'sts:AssumeRoleWithWebIdentity',
          Condition: {
            StringEquals: {
              'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
              'token.actions.githubusercontent.com:sub': subject,
            },
          },
        }),
      ],
    },
  });
});

it('can only assume the CDK bootstrap roles', () => {
  const policies = Object.values(template.findResources('AWS::IAM::Policy'));
  expect(policies).toHaveLength(1);
  const statements = policies[0]!.Properties.PolicyDocument.Statement;
  expect(statements).toHaveLength(1);
  expect(statements[0].Action).toBe('sts:AssumeRole');
  expect(statements[0].Resource).toHaveLength(3);
  for (const resource of statements[0].Resource) {
    expect(JSON.stringify(resource)).toMatch(
      /role\/cdk-hnb659fds-(deploy|file-publishing|lookup)-role-/,
    );
  }
});
