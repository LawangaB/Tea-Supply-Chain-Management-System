// Harvests – US-017 (ESPTSCMS-81).
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createHarvestSchema } from '../validation/schemas.js';
import * as harvests from '../controllers/harvests.controller.js';

const router = Router();

router.get('/', authorize('harvest:read'), harvests.listHarvests);
router.post('/', authorize('harvest:create'), validate(createHarvestSchema), harvests.createHarvest);

export default router;
