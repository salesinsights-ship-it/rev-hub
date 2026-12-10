import { migrate } from './migrate';
const url = process.env.MIGRATOR_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) { console.error('Set MIGRATOR_DATABASE_URL'); process.exit(1); }
migrate(url).then((a) => { console.log(a.length ? `applied ${a.length}` : 'up to date'); }).catch((e) => { console.error(e); process.exit(1); });
