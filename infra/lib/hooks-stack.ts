import { join } from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import { HttpApi, HttpStage, LogGroupLogDestination } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { AttributeType, Billing, StreamViewType, TableV2 } from 'aws-cdk-lib/aws-dynamodb';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction as LambdaTarget } from 'aws-cdk-lib/aws-events-targets';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import {
  Architecture,
  Code,
  FilterCriteria,
  FilterRule,
  Function as LambdaFunction,
  RecursiveLoop,
  Runtime,
  StartingPosition,
} from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { DynamoEventSource, SqsDlq, SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import { Budget } from './budget.ts';
import { Monitoring } from './monitoring.ts';

const ROOT = join(import.meta.dirname, '../..');
const DELIVERY_TIMEOUT = Duration.seconds(10);
/** AWS asks for a visibility timeout of six function timeouts, to leave room for throttled retries. */
const VISIBILITY_FACTOR = 6;

export interface HooksStackProps extends StackProps {
  /** `dev` deletes its data with the stack. Any other stage keeps it. */
  stage: string;
  alertEmail?: string;
  monthlyBudgetUsd: number;
  /** Publishes sample events to this app, for the public demo. */
  demoAppId?: string;
  llm: { provider: string; model?: string; baseUrl?: string; apiKeyParameter?: string };
}

export class HooksStack extends Stack {
  constructor(scope: Construct, id: string, props: HooksStackProps) {
    super(scope, id, { ...props, tags: { project: 'ross-hooks', stage: props.stage } });
    const disposable = props.stage === 'dev';
    const removalPolicy = disposable ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN;

    const key = (name: string) => ({ name, type: AttributeType.STRING });
    const table = new TableV2(this, 'Table', {
      partitionKey: key('pk'),
      sortKey: key('sk'),
      globalSecondaryIndexes: ['gsi1', 'gsi2'].map((indexName) => ({
        indexName,
        partitionKey: key(`${indexName}pk`),
        sortKey: key(`${indexName}sk`),
      })),
      billing: Billing.onDemand(),
      timeToLiveAttribute: 'expiresAt',
      dynamoStream: StreamViewType.NEW_AND_OLD_IMAGES,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: !disposable,
      removalPolicy,
    });

    const deadLetters = (name: string) =>
      new Queue(this, name, { enforceSSL: true, retentionPeriod: Duration.days(14) });
    const workQueue = (name: string, consumerTimeout: Duration) => {
      const deadLetterQueue = deadLetters(`${name}DeadLetters`);
      const queue = new Queue(this, name, {
        enforceSSL: true,
        visibilityTimeout: Duration.seconds(consumerTimeout.toSeconds() * VISIBILITY_FACTOR),
        deadLetterQueue: { queue: deadLetterQueue, maxReceiveCount: 5 },
      });
      return { queue, deadLetterQueue, consumerTimeout };
    };
    // One request limit plus the reads and writes around it. The lease is 25 s, the queue hides
    // the message for 180 s: a message that comes back always finds the old lease expired.
    const deliveries = workQueue('Deliveries', Duration.seconds(30));
    const diagnoses = workQueue('Diagnoses', Duration.seconds(60));
    const streamFailures = deadLetters('StreamFailures');

    const logGroup = (name: string) =>
      new LogGroup(this, `${name}Logs`, { retention: RetentionDays.TWO_WEEKS, removalPolicy });
    const nodeFunction = (
      name: string,
      options: {
        timeout: Duration;
        memorySize: number;
        environment?: Record<string, string>;
        recursiveLoop?: RecursiveLoop;
        onFailure?: SqsDestination;
      },
    ) =>
      new NodejsFunction(this, name, {
        ...options,
        entry: join(ROOT, `packages/functions/src/lambda/${name.toLowerCase()}.ts`),
        projectRoot: ROOT,
        depsLockFilePath: join(ROOT, 'pnpm-lock.yaml'),
        runtime: Runtime.NODEJS_26_X,
        architecture: Architecture.ARM_64,
        logGroup: logGroup(name),
        environment: {
          TABLE_NAME: table.tableName,
          NODE_OPTIONS: '--enable-source-maps',
          ...options.environment,
        },
        bundling: {
          format: OutputFormat.ESM,
          minify: true,
          sourceMap: true,
          sourcesContent: false,
          // Bundle the SDK too: the version we test is the one that runs, and unused parts are dropped.
          externalModules: [],
          // The ESM builds: smaller, and free of the require() calls that an ESM bundle cannot make.
          mainFields: ['module', 'main'],
        },
      });

    const api = nodeFunction('Api', { timeout: Duration.seconds(15), memorySize: 512 });
    const dispatcher = nodeFunction('Dispatcher', {
      timeout: Duration.seconds(60),
      memorySize: 512,
      environment: {
        DELIVERIES_QUEUE_URL: deliveries.queue.queueUrl,
        DIAGNOSES_QUEUE_URL: diagnoses.queue.queueUrl,
      },
    });
    const deliver = nodeFunction('Deliver', {
      timeout: deliveries.consumerTimeout,
      memorySize: 256,
      environment: {
        DELIVERIES_QUEUE_URL: deliveries.queue.queueUrl,
        DELIVERY_TIMEOUT_MS: String(DELIVERY_TIMEOUT.toMilliseconds()),
      },
      // A 6 hour wait is 24 hops of 15 minutes through the queue. Lambda takes that for an
      // infinite loop and drops the message after about 16, unless told it is intended.
      recursiveLoop: RecursiveLoop.ALLOW,
    });
    const { provider, model, baseUrl, apiKeyParameter } = props.llm;
    const diagnose = new LambdaFunction(this, 'Diagnose', {
      runtime: Runtime.PYTHON_3_13,
      architecture: Architecture.ARM_64,
      handler: 'diagnose.handler.handler',
      code: Code.fromAsset(join(ROOT, 'services/diagnose/src'), {
        exclude: ['**/__pycache__', '**/*.pyc'],
      }),
      timeout: diagnoses.consumerTimeout,
      memorySize: 256,
      logGroup: logGroup('Diagnose'),
      environment: {
        TABLE_NAME: table.tableName,
        LLM_PROVIDER: provider,
        ...(model && { LLM_MODEL: model }),
        ...(baseUrl && { LLM_BASE_URL: baseUrl }),
        ...(apiKeyParameter && { LLM_API_KEY_PARAMETER: apiKeyParameter }),
      },
    });

    // A transaction needs no permission of its own, only those of the writes inside it.
    const indexes = `${table.tableArn}/index/*`;
    const allow = (fn: LambdaFunction, actions: string[], ...resources: string[]) =>
      fn.addToRolePolicy(new PolicyStatement({ actions, resources }));
    allow(api, ['dynamodb:Query'], table.tableArn, indexes);
    allow(
      api,
      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
      table.tableArn,
    );
    allow(
      dispatcher,
      ['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
      table.tableArn,
    );
    allow(dispatcher, ['sqs:SendMessage'], deliveries.queue.queueArn, diagnoses.queue.queueArn);
    allow(deliver, ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'], table.tableArn);
    allow(deliver, ['sqs:SendMessage'], deliveries.queue.queueArn);
    allow(
      diagnose,
      ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:ConditionCheckItem'],
      table.tableArn,
    );
    if (apiKeyParameter) {
      allow(
        diagnose,
        ['ssm:GetParameter'],
        this.formatArn({
          service: 'ssm',
          resource: 'parameter',
          resourceName: apiKeyParameter.replace(/^\//, ''),
        }),
      );
    }

    const changed = (kind: string, events: string[], status?: string[]) =>
      FilterCriteria.filter({
        eventName: FilterRule.or(...events),
        dynamodb: {
          NewImage: {
            kind: { S: FilterRule.isEqual(kind) },
            ...(status && { status: { S: FilterRule.or(...status) } }),
          },
        },
      });
    dispatcher.addEventSource(
      new DynamoEventSource(table, {
        startingPosition: StartingPosition.TRIM_HORIZON,
        batchSize: 100,
        reportBatchItemFailures: true,
        bisectBatchOnError: true,
        // An outage shorter than this loses nothing. A record that can never work blocks its
        // shard for this long, then its position goes to the queue, 23 h before it expires.
        maxRecordAge: Duration.hours(1),
        onFailure: new SqsDlq(streamFailures),
        // Claims (in_flight), counters and endpoint changes never wake the function.
        filters: [
          changed('event', ['INSERT']),
          changed('attempt', ['INSERT']),
          changed('delivery', ['INSERT', 'MODIFY'], ['scheduled', 'delivered', 'dead']),
        ],
      }),
    );
    // A new account can start with a quota as low as 10 concurrent executions, too few to reserve
    // any for the API. These caps keep a backlog from using them all.
    deliver.addEventSource(
      new SqsEventSource(deliveries.queue, {
        batchSize: 10,
        maxConcurrency: 3,
        reportBatchItemFailures: true,
      }),
    );
    diagnose.addEventSource(
      new SqsEventSource(diagnoses.queue, {
        batchSize: 5,
        maxConcurrency: 2,
        reportBatchItemFailures: true,
      }),
    );

    const reconcile = nodeFunction('Reconcile', {
      timeout: Duration.minutes(5),
      memorySize: 256,
      // Two more tries, then the failure waits in a queue that already has an alarm.
      onFailure: new SqsDestination(streamFailures),
    });
    allow(reconcile, ['dynamodb:Query'], indexes);
    allow(reconcile, ['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem'], table.tableArn);
    new Rule(this, 'ReconcileSchedule', {
      schedule: Schedule.rate(Duration.hours(1)),
      targets: [new LambdaTarget(reconcile)],
    });

    const heartbeats = nodeFunction('Heartbeats', {
      timeout: Duration.seconds(30),
      memorySize: 256,
      onFailure: new SqsDestination(streamFailures),
    });
    allow(heartbeats, ['dynamodb:Query'], indexes);
    allow(
      heartbeats,
      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
      table.tableArn,
    );
    new Rule(this, 'HeartbeatsSchedule', {
      schedule: Schedule.rate(Duration.minutes(5)),
      targets: [new LambdaTarget(heartbeats)],
    });

    if (props.demoAppId) {
      const demo = nodeFunction('Demo', {
        timeout: Duration.seconds(30),
        memorySize: 256,
        environment: { DEMO_APP_ID: props.demoAppId },
      });
      allow(
        demo,
        ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
        table.tableArn,
      );
      new Rule(this, 'DemoSchedule', {
        schedule: Schedule.rate(Duration.minutes(20)),
        targets: [new LambdaTarget(demo, { retryAttempts: 0 })],
      });
    }

    const httpApi = new HttpApi(this, 'HttpApi', {
      apiName: `ross-hooks-${props.stage}`,
      createDefaultStage: false,
      defaultIntegration: new HttpLambdaIntegration('ApiIntegration', api),
    });
    const stage = new HttpStage(this, 'DefaultStage', {
      httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 20, burstLimit: 40 },
      accessLogSettings: {
        destination: new LogGroupLogDestination(logGroup('Access')),
        format: AccessLogFormat.custom(
          JSON.stringify({
            requestId: '$context.requestId',
            ip: '$context.identity.sourceIp',
            method: '$context.httpMethod',
            path: '$context.path',
            status: '$context.status',
            latencyMs: '$context.responseLatency',
            error: '$context.integrationErrorMessage',
          }),
        ),
      },
    });

    new Monitoring(this, 'Monitoring', {
      stage: props.stage,
      alertEmail: props.alertEmail,
      httpApi,
      functions: { api, dispatcher, deliver, diagnose },
      deliveries: deliveries.queue,
      deadLetterQueues: {
        deliveries: deliveries.deadLetterQueue,
        diagnoses: diagnoses.deadLetterQueue,
        stream: streamFailures,
      },
    });
    if (props.alertEmail) {
      new Budget(this, 'Budget', { limitUsd: props.monthlyBudgetUsd, email: props.alertEmail });
    }

    new CfnOutput(this, 'ApiUrl', { value: stage.url });
    new CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
