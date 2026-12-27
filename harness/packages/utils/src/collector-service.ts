// The collector runs as a systemd user unit, installed by collector/service/install.ts.
// Nothing else starts, restarts or stops it.
export const COLLECTOR_UNIT = 'harness-collector.service';
