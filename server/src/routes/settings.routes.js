// Security settings & technical configuration – US-009 (ESPTSCMS-75), ADM only (M1-R5/R6).
// Business rules and prices are not settings: they have their own screens with approval.
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { updateSettingsSchema } from '../validation/schemas.js';
import * as settings from '../controllers/settings.controller.js';

const router = Router();

router.get('/', authorize('setting:read'), settings.list);
router.put('/', authorize('setting:update'), validate(updateSettingsSchema), settings.update);

export default router;
