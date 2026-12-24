import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import { Construct } from 'constructs';

/** Covers the whole account, not only this stack. Budgets without actions are free. */
export class Budget extends Construct {
  constructor(scope: Construct, id: string, props: { limitUsd: number; email: string }) {
    super(scope, id);
    const notify = (notificationType: 'ACTUAL' | 'FORECASTED', threshold: number) => ({
      notification: { notificationType, threshold, comparisonOperator: 'GREATER_THAN' },
      subscribers: [{ subscriptionType: 'EMAIL', address: props.email }],
    });
    new CfnBudget(this, 'Monthly', {
      budget: {
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.limitUsd, unit: 'USD' },
        // Free Tier credits would hide the spending until the day they run out.
        costTypes: { includeCredit: false, includeRefund: false },
      },
      notificationsWithSubscribers: [
        notify('ACTUAL', 50),
        notify('ACTUAL', 100),
        notify('FORECASTED', 100),
      ],
    });
  }
}
