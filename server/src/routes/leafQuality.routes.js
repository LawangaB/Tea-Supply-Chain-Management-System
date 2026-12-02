// Incoming leaf quality – US-024/025 (ESPTSCMS-85).
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { assessLeafSchema, leafDecisionSchema } from '../validation/schemas.js';
import * as lq from '../controllers/leafQuality.controller.js';

const router = Router();

router.get('/parameters', authorize('leafquality:read'), lq.listParameters);
router.get('/batches', authorize('leafquality:read'), lq.listBatches);
router.get('/batches/:id', authorize('leafquality:read'), lq.getBatch);
router.post('/assess', authorize('leafquality:decide'), validate(assessLeafSchema), lq.assess);
router.post('/batches/:id/decision', authorize('leafquality:decide'), validate(leafDecisionSchema), lq.decide);

export default router;
