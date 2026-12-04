import { ChannexPilotError, readChannexInventory, readChannexPilot } from '../supabase/functions/_shared/providers/channex.ts';

const env = process.env;
try {
  const apiKey = env.CHANNEX_STAGING_API_KEY ?? '';
  const mapping = {
    propertyId: env.CHANNEX_PILOT_PROPERTY_ID ?? '',
    roomTypeId: env.CHANNEX_PILOT_ROOM_TYPE_ID ?? '',
  };
  if (process.argv[2] === '--inventory') {
    const inventory = await readChannexInventory({ ...mapping,
      ratePlanId: env.CHANNEX_PILOT_RATE_PLAN_ID ?? '', from: env.CHANNEX_PILOT_FROM ?? '', through: env.CHANNEX_PILOT_THROUGH ?? '',
    }, apiKey);
    console.log(JSON.stringify(inventory, null, 2));
    if (inventory.missingMetadata.length || Object.values(inventory.missing).some((count) => count > 0)) process.exitCode = 2;
  } else {
    const report = await readChannexPilot({ ...mapping,
      spaceId: env.EVERYSPACE_PILOT_SPACE_ID ?? '', channel: env.CHANNEX_PILOT_CHANNEL ?? '', timeZone: env.CHANNEX_PILOT_TIME_ZONE ?? '',
    }, apiKey);

    const accepted = { new: 0, modified: 0, cancelled: 0 };
    for (const revision of report.revisions) accepted[revision.change]++;
    console.log(JSON.stringify({ scanned: report.scanned, more: report.more, accepted, rejected: report.rejected }, null, 2));
    if (report.more !== false || Object.keys(report.rejected).length) process.exitCode = 2;
  }
} catch (error) {
  const issue = error instanceof ChannexPilotError ? {
    code: error.code, message: error.message, status: error.status, retryAfterSeconds: error.retryAfterSeconds,
  } : { code: 'unexpected', message: 'The Channex staging preview failed.' };
  console.error(JSON.stringify(issue));
  process.exitCode = 1;
}
