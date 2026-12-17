import { WarehouseConflict } from '../lib/liekan/warehouse/control-db';

export async function runAnalyticsMaintenance(steps: Record<string, () => Promise<unknown>>) {
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run();
    } catch (error) {
      if (error instanceof WarehouseConflict) throw error;
      console.error(
        JSON.stringify({
          event: 'analytics-maintenance-failed',
          step,
          errorType: error instanceof Error ? error.constructor.name : typeof error,
        }),
      );
    }
  }
}
