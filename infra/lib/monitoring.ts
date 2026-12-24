import { Duration } from 'aws-cdk-lib';
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2';
import {
  Dashboard,
  GraphWidget,
  type IMetric,
  type Metric,
  TreatMissingData,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import type { Function as LambdaFunction } from 'aws-cdk-lib/aws-lambda';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Queue } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

const PERIOD = Duration.minutes(5);

export interface MonitoringProps {
  stage: string;
  alertEmail?: string;
  httpApi: HttpApi;
  functions: Record<'api' | 'dispatcher' | 'deliver' | 'diagnose', LambdaFunction>;
  deliveries: Queue;
  deadLetterQueues: Record<'deliveries' | 'diagnoses' | 'stream', Queue>;
}

/** Ten alarms and one dashboard: exactly what CloudWatch gives for free. */
export class Monitoring extends Construct {
  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const { httpApi, functions, deliveries, deadLetterQueues } = props;

    const topic = new Topic(this, 'Alerts');
    if (props.alertEmail) topic.addSubscription(new EmailSubscription(props.alertEmail));

    const alarm = (name: string, metric: Metric, threshold: number, alarmDescription: string) => {
      const created = metric.createAlarm(this, name, {
        threshold,
        evaluationPeriods: 1,
        alarmDescription,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      });
      created.addAlarmAction(new SnsAction(topic));
    };
    const capitalize = (name: string) => name[0]!.toUpperCase() + name.slice(1);

    const waiting = Object.entries(deadLetterQueues).map(([name, queue]) => {
      const metric = queue.metricApproximateNumberOfMessagesVisible({
        period: PERIOD,
        statistic: 'max',
      });
      alarm(`${capitalize(name)}DeadLetters`, metric, 1, `Messages were given up on: ${name}`);
      return metric.with({ label: name });
    });
    const errors = Object.entries(functions).map(([name, fn]) => {
      const metric = fn.metricErrors({ period: PERIOD });
      alarm(`${capitalize(name)}Errors`, metric, 1, `${name} crashed or timed out`);
      return metric.with({ label: name });
    });
    const iteratorAge = functions.dispatcher.metric('IteratorAge', {
      period: PERIOD,
      statistic: 'max',
    });
    alarm(
      'StreamBehind',
      iteratorAge,
      Duration.minutes(5).toMilliseconds(),
      'The dispatcher is not keeping up: accepted events are not being queued',
    );
    const serverErrors = httpApi.metricServerError({ period: PERIOD, statistic: 'sum' });
    alarm('ApiServerErrors', serverErrors, 1, 'The API answered with a 5xx');
    // Retries wait inside the queue for up to 15 minutes, so only more than that is a backlog.
    const oldest = deliveries.metricApproximateAgeOfOldestMessage({ period: PERIOD });
    alarm(
      'DeliveriesBehind',
      oldest,
      Duration.minutes(30).toSeconds(),
      'Deliveries are waiting longer than any retry should',
    );

    const graph = (title: string, left: IMetric[], right: IMetric[] = []) =>
      new GraphWidget({ title, left, right, width: 8, height: 6 });
    const perFunction = (metric: (fn: LambdaFunction, name: string) => IMetric) =>
      Object.entries(functions).map(([name, fn]) => metric(fn, name));
    new Dashboard(this, 'Dashboard', {
      dashboardName: `ross-hooks-${props.stage}`,
      defaultInterval: Duration.hours(3),
      widgets: [
        [
          graph('API requests', [
            httpApi.metricCount({ period: PERIOD, statistic: 'sum' }),
            httpApi.metricClientError({ period: PERIOD, statistic: 'sum' }),
            serverErrors,
          ]),
          graph('API latency (ms)', [
            httpApi.metricLatency({ period: PERIOD, statistic: 'p50', label: 'p50' }),
            httpApi.metricLatency({ period: PERIOD, statistic: 'p95', label: 'p95' }),
          ]),
          graph('Function errors', errors),
        ],
        [
          graph(
            'Delivery queue',
            [
              deliveries.metricApproximateNumberOfMessagesVisible({ period: PERIOD }),
              deliveries.metricApproximateNumberOfMessagesDelayed({ period: PERIOD }),
            ],
            [oldest],
          ),
          graph('Given up on', waiting),
          graph('Stream iterator age (ms)', [iteratorAge]),
        ],
        [
          graph(
            'Invocations',
            perFunction((fn, name) => fn.metricInvocations({ period: PERIOD, label: name })),
          ),
          graph(
            'Duration p95 (ms)',
            perFunction((fn, name) =>
              fn.metricDuration({ period: PERIOD, statistic: 'p95', label: name }),
            ),
          ),
          graph(
            'Throttles',
            perFunction((fn, name) => fn.metricThrottles({ period: PERIOD, label: name })),
          ),
        ],
      ],
    });
  }
}
