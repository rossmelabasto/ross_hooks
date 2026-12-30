import { tableDefinition } from '@ross-hooks/core';
import { depsFromEnv } from '@ross-hooks/functions';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HooksStack, type HooksStackProps } from '../lib/hooks-stack.ts';

function synth(props: Partial<HooksStackProps> = {}): Template {
  // `cdk synth` does the real bundling; here only the template matters.
  const app = new App({
    context: { 'aws:cdk:bundling-stacks': [], '@aws-cdk/aws-iam:minimizePolicies': true },
  });
  return Template.fromStack(
    new HooksStack(app, 'Test', {
      env: { region: 'us-east-1' },
      stage: 'dev',
      monthlyBudgetUsd: 5,
      llm: { provider: 'none' },
      ...props,
    }),
  );
}

// biome-ignore lint/suspicious/noExplicitAny: templates are plain JSON
type Json = any;
type Properties = Record<string, Json>;
interface Statement {
  Effect: string;
  Action: string | string[];
  Resource: unknown;
}

const template = synth();
const withDemo = synth({ demoAppId: 'app_demo' });

const find = (type: string, prefix: string, from = template) => {
  const matches = Object.entries(from.findResources(type)).filter(([id]) =>
    new RegExp(`^${prefix}[0-9A-F]{8}$`).test(id),
  );
  expect(matches, `${type} ${prefix}`).toHaveLength(1);
  const [id, resource] = matches[0]!;
  return { id, properties: resource.Properties as Properties };
};
const lambda = (name: string, from = template) => find('AWS::Lambda::Function', name, from);
const queue = (name: string) => find('AWS::SQS::Queue', name);
const mappingOf = (name: string) => {
  const { id } = lambda(name);
  const mappings = Object.values(template.findResources('AWS::Lambda::EventSourceMapping'));
  return mappings.find((m) => m.Properties.FunctionName.Ref === id)!.Properties as Properties;
};

/** What a function may do, as `resource: actions`, with the logical ids made readable. */
function permissions(name: string, from = template): Record<string, string[]> {
  const role = lambda(name, from).properties.Role['Fn::GetAtt'][0] as string;
  const statements = Object.values(from.findResources('AWS::IAM::Policy'))
    .filter((policy) => policy.Properties.Roles.some((r: { Ref: string }) => r.Ref === role))
    .flatMap((policy) => policy.Properties.PolicyDocument.Statement as Statement[]);
  const result: Record<string, string[]> = {};
  for (const { Effect, Action, Resource } of statements) {
    expect(Effect).toBe('Allow');
    for (const resource of [Resource].flat()) {
      const key = JSON.stringify(resource)
        .replace(/\{"Fn::GetAtt":\["([A-Za-z]+?)[0-9A-F]{8}","(\w+)"\]\}/g, '$1.$2')
        .replace(/^\{"Fn::Join":\["",\[(.+)\]\]\}$/, '$1')
        .replaceAll('"', '');
      result[key] = [...(result[key] ?? []), ...[Action].flat()].sort();
    }
  }
  return result;
}

const CONSUME = [
  'sqs:ChangeMessageVisibility',
  'sqs:DeleteMessage',
  'sqs:GetQueueAttributes',
  'sqs:GetQueueUrl',
  'sqs:ReceiveMessage',
];

describe('table', () => {
  const { properties } = find('AWS::DynamoDB::GlobalTable', 'Table');

  it('has the same keys, indexes and stream as the local table', () => {
    const local = tableDefinition('any');
    expect(properties.KeySchema).toEqual(local.KeySchema);
    expect(properties.GlobalSecondaryIndexes).toEqual(local.GlobalSecondaryIndexes);
    expect(properties.AttributeDefinitions).toEqual(local.AttributeDefinitions);
    expect(properties.BillingMode).toBe(local.BillingMode);
    expect(properties.StreamSpecification.StreamViewType).toBe(
      local.StreamSpecification!.StreamViewType,
    );
  });

  it('expires old items and can be restored', () => {
    expect(properties.TimeToLiveSpecification).toEqual({
      AttributeName: 'expiresAt',
      Enabled: true,
    });
    expect(properties.Replicas[0].PointInTimeRecoverySpecification).toEqual({
      PointInTimeRecoveryEnabled: true,
    });
  });

  it('is deleted with the stack only in dev', () => {
    template.hasResource('AWS::DynamoDB::GlobalTable', { DeletionPolicy: 'Delete' });
    const prod = synth({ stage: 'prod' });
    prod.hasResource('AWS::DynamoDB::GlobalTable', {
      DeletionPolicy: 'Retain',
      Properties: { Replicas: [Match.objectLike({ DeletionProtectionEnabled: true })] },
    });
  });
});

describe('queues', () => {
  it.each(['Deliveries', 'Diagnoses'])('%s gives up after five tries', (name) => {
    expect(queue(name).properties.RedrivePolicy).toEqual({
      deadLetterTargetArn: { 'Fn::GetAtt': [queue(`${name}DeadLetters`).id, 'Arn'] },
      maxReceiveCount: 5,
    });
  });

  it('refuse plain HTTP', () => {
    const queues = Object.keys(template.findResources('AWS::SQS::Queue'));
    const policies = Object.values(template.findResources('AWS::SQS::QueuePolicy'));
    const secured = policies
      .filter((policy) =>
        policy.Properties.PolicyDocument.Statement.some(
          (s: Properties) =>
            s.Effect === 'Deny' && s.Condition?.Bool?.['aws:SecureTransport'] === 'false',
        ),
      )
      .map((policy) => policy.Properties.Queues[0].Ref);
    expect(secured.sort()).toEqual(queues.sort());
  });

  it.each([
    ['Deliver', 'Deliveries'],
    ['Diagnose', 'Diagnoses'],
  ])('%s has time to finish before its message comes back', (fn, name) => {
    const visibility = queue(name).properties.VisibilityTimeout;
    expect(visibility).toBeGreaterThanOrEqual(6 * lambda(fn).properties.Timeout);
  });

  describe('lease', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('ends before the message comes back, and lasts longer than a request', () => {
      const variables = lambda('Deliver').properties.Environment.Variables;
      vi.stubEnv('TABLE_NAME', 'any');
      vi.stubEnv('AWS_REGION', 'us-east-1');
      vi.stubEnv('LEASE_MS', variables.LEASE_MS);
      vi.stubEnv('DELIVERY_TIMEOUT_MS', variables.DELIVERY_TIMEOUT_MS);
      const { leaseMs, timeoutMs } = depsFromEnv().config;
      expect(leaseMs).toBeLessThan(queue('Deliveries').properties.VisibilityTimeout * 1000);
      expect(leaseMs).toBeGreaterThan(timeoutMs);
      expect(lambda('Deliver').properties.Timeout * 1000).toBeGreaterThan(timeoutMs);
    });
  });
});

describe('functions', () => {
  it('never allow private targets', () => {
    for (const stack of [template, synth({ stage: 'prod', alertEmail: 'a@example.com' })]) {
      expect(JSON.stringify(stack.toJSON())).not.toContain('ALLOW_PRIVATE_TARGETS');
    }
  });

  it('may do only what their code does', () => {
    expect(permissions('Api')).toEqual({
      'Table.Arn': [
        'dynamodb:DeleteItem',
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:Query',
        'dynamodb:UpdateItem',
      ],
      'Table.Arn,/index/*': ['dynamodb:Query'],
    });
    expect(permissions('Dispatcher')).toEqual({
      'Table.Arn': ['dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
      'Table.StreamArn': [
        'dynamodb:DescribeStream',
        'dynamodb:GetRecords',
        'dynamodb:GetShardIterator',
        'dynamodb:ListStreams',
      ],
      'Deliveries.Arn': ['sqs:SendMessage'],
      'Diagnoses.Arn': ['sqs:SendMessage'],
      'StreamFailures.Arn': ['sqs:GetQueueAttributes', 'sqs:GetQueueUrl', 'sqs:SendMessage'],
    });
    expect(permissions('Deliver')).toEqual({
      'Table.Arn': ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
      'Deliveries.Arn': [...CONSUME, 'sqs:SendMessage'],
    });
    expect(permissions('Diagnose')).toEqual({
      'Table.Arn': [
        'dynamodb:ConditionCheckItem',
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:Query',
      ],
      'Diagnoses.Arn': CONSUME,
    });
  });

  it('reads the model key only when there is one, and only that one', () => {
    const configured = synth({
      llm: {
        provider: 'openai_compatible',
        model: 'some-model',
        baseUrl: 'https://llm.example.com/v1',
        apiKeyParameter: '/ross-hooks/llm-key',
      },
    });
    const ssm = Object.entries(permissions('Diagnose', configured)).filter(([, actions]) =>
      actions.some((action) => action.startsWith('ssm:')),
    );
    expect(ssm).toEqual([
      [expect.stringMatching(/:parameter\/ross-hooks\/llm-key$/), ['ssm:GetParameter']],
    ]);
    expect(lambda('Diagnose', configured).properties.Environment.Variables).toMatchObject({
      LLM_PROVIDER: 'openai_compatible',
      LLM_MODEL: 'some-model',
      LLM_BASE_URL: 'https://llm.example.com/v1',
      LLM_API_KEY_PARAMETER: '/ross-hooks/llm-key',
    });
  });

  it('keep logs for two weeks', () => {
    template.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 14 });
    for (const fn of Object.values(template.findResources('AWS::Lambda::Function'))) {
      expect(fn.Properties.LoggingConfig.LogGroup).toBeDefined();
    }
  });
});

describe('event sources', () => {
  it('retry only what failed', () => {
    template.allResourcesProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
    expect(mappingOf('Dispatcher')).toMatchObject({
      BisectBatchOnFunctionError: true,
      StartingPosition: 'TRIM_HORIZON',
      DestinationConfig: {
        OnFailure: { Destination: { 'Fn::GetAtt': [queue('StreamFailures').id, 'Arn'] } },
      },
    });
    expect(mappingOf('Deliver').ScalingConfig.MaximumConcurrency).toBe(3);
    expect(mappingOf('Diagnose').ScalingConfig.MaximumConcurrency).toBe(2);
  });

  it('lets long retries hop through the queue more than 16 times', () => {
    expect(lambda('Deliver').properties.RecursiveLoop).toBe('Allow');
  });

  describe('stream filter', () => {
    const patterns = mappingOf('Dispatcher').FilterCriteria.Filters.map((f: { Pattern: string }) =>
      JSON.parse(f.Pattern),
    );
    const matches = (pattern: Json, value: Json): boolean =>
      Array.isArray(pattern)
        ? pattern.includes(value)
        : Object.entries(pattern).every(([k, p]) => value !== undefined && matches(p, value[k]));
    const wakes = (eventName: string, kind: string, status?: string) =>
      patterns.some((pattern: unknown) =>
        matches(pattern, {
          eventName,
          dynamodb: { NewImage: { kind: { S: kind }, ...(status && { status: { S: status } }) } },
        }),
      );

    it.each<[string, string, string?]>([
      ['INSERT', 'event'],
      ['INSERT', 'delivery', 'scheduled'],
      ['MODIFY', 'delivery', 'scheduled'],
      ['MODIFY', 'delivery', 'delivered'],
      ['MODIFY', 'delivery', 'dead'],
      ['INSERT', 'attempt'],
    ])('passes %s %s %s', (eventName, kind, status) => {
      expect(wakes(eventName, kind, status)).toBe(true);
    });

    it.each<[string, string, string?]>([
      ['MODIFY', 'event'],
      ['MODIFY', 'delivery', 'in_flight'],
      ['INSERT', 'stats'],
      ['MODIFY', 'stats'],
      ['MODIFY', 'endpoint', 'active'],
      ['INSERT', 'idempotency'],
      ['INSERT', 'diagnosis'],
    ])('drops %s %s %s', (eventName, kind, status) => {
      expect(wakes(eventName, kind, status)).toBe(false);
    });

    it('drops deletions', () => {
      const removed = { eventName: 'REMOVE', dynamodb: { OldImage: { kind: { S: 'event' } } } };
      expect(patterns.some((pattern: unknown) => matches(pattern, removed))).toBe(false);
    });
  });
});

describe('api', () => {
  it('sends every route to one function, throttled and logged', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: '$default' });
    template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      PayloadFormatVersion: '2.0',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
      AccessLogSettings: { DestinationArn: Match.anyValue() },
    });
  });
});

describe('alarms', () => {
  it('cover dead letters, crashes, delays and API errors, and stay in the free tier', () => {
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm'));
    const count = (metric: string) =>
      alarms.filter((alarm) => alarm.Properties.MetricName === metric).length;
    expect(count('ApproximateNumberOfMessagesVisible')).toBe(3);
    expect(count('Errors')).toBe(4);
    expect(count('IteratorAge')).toBe(1);
    expect(count('ApproximateAgeOfOldestMessage')).toBe(1);
    expect(count('5xx')).toBe(1);
    expect(alarms).toHaveLength(10);
    for (const alarm of alarms) expect(alarm.Properties.AlarmActions).toHaveLength(1);
  });

  it('send an email and watch the budget only when there is an address', () => {
    template.resourceCountIs('AWS::SNS::Subscription', 0);
    template.resourceCountIs('AWS::Budgets::Budget', 0);
    const withEmail = synth({ alertEmail: 'a@example.com' });
    withEmail.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'a@example.com',
    });
    withEmail.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetLimit: { Amount: 5, Unit: 'USD' }, TimeUnit: 'MONTHLY' },
    });
  });
});

it('has nothing with a fixed hourly price', () => {
  const types = Object.values(template.toJSON().Resources as Record<string, { Type: string }>);
  expect(types.filter(({ Type }) => /^AWS::(EC2|RDS|ECS|ElastiCache|KMS)::/.test(Type))).toEqual(
    [],
  );
});

describe('reconcile', () => {
  it('runs every hour and can only touch the table', () => {
    template.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(1 hour)' });
    expect(permissions('Reconcile')).toEqual({
      'Table.Arn': ['dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
      'Table.Arn,/index/*': ['dynamodb:Query'],
      'StreamFailures.Arn': ['sqs:GetQueueAttributes', 'sqs:GetQueueUrl', 'sqs:SendMessage'],
    });
  });

  it('leaves its failures in a queue that has an alarm', () => {
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: lambda('Reconcile').id },
      DestinationConfig: {
        OnFailure: { Destination: { 'Fn::GetAtt': [queue('StreamFailures').id, 'Arn'] } },
      },
    });
  });
});

describe('heartbeats', () => {
  it('are checked every five minutes, by a function that can only touch the table', () => {
    template.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(5 minutes)' });
    expect(permissions('Heartbeats')).toEqual({
      'Table.Arn': ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
      'Table.Arn,/index/*': ['dynamodb:Query'],
      'StreamFailures.Arn': ['sqs:GetQueueAttributes', 'sqs:GetQueueUrl', 'sqs:SendMessage'],
    });
  });
});

describe('demo', () => {
  it('is not created unless an app is given', () => {
    expect(Object.keys(template.findResources('AWS::Events::Rule')).sort()).toEqual([
      expect.stringMatching(/^HeartbeatsSchedule/),
      expect.stringMatching(/^ReconcileSchedule/),
    ]);
  });

  it('publishes on a schedule and can only touch the table', () => {
    withDemo.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(20 minutes)' });
    expect(lambda('Demo', withDemo).properties.Environment.Variables.DEMO_APP_ID).toBe('app_demo');
    const actions = Object.values(permissions('Demo', withDemo)).flat();
    expect(actions.filter((action) => !action.startsWith('logs:')).sort()).toEqual([
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:Query',
      'dynamodb:UpdateItem',
    ]);
  });
});
