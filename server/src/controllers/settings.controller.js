// Security settings & technical configuration – US-009 (ESPTSCMS-75). Rules live in services/settings.service.js.
import { listSettings, updateSettings } from '../services/settings.service.js';

export async function list(req, res) {
  res.json(await listSettings());
}

export async function update(req, res) {
  res.json(await updateSettings({ req, values: req.body.values, reason: req.body.reason }));
}
