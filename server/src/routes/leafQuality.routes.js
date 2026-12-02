// Incoming leaf quality – US-024/025 (ESPTSCMS-85).
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { assessLeafSchema, leafDecisionSchema } from '../validation/schemas.js';
import * as lq from '../controllers/leafQuality.controller.js';
import * as lqc from '../controllers/leafQualityConfig.controller.js';
import * as us027 from '../validation/schemas.js';

const router = Router();

router.get('/parameters', authorize('leafquality:read'), lq.listParameters);
router.get('/batches', authorize('leafquality:read'), lq.listBatches);
router.get('/batches/:id', authorize('leafquality:read'), lq.getBatch);
router.post('/assess', authorize('leafquality:decide'), validate(assessLeafSchema), lq.assess);
router.post('/batches/:id/decision', authorize('leafquality:decide'), validate(leafDecisionSchema), lq.decide);

// Inspection parameters / grading rules with approval – US-027 (ESPTSCMS-87)
router.get('/parameters/versions', authorize('leafquality:read'), lqc.listVersions);
router.post('/parameters', authorize('leafquality:configure'), validate(us027.leafParameterSchema), lqc.createParameter);
router.patch('/parameters/:id', authorize('leafquality:configure'), validate(us027.leafParameterPatchSchema), lqc.updateParameter);
router.post('/parameters/:id/approve', authorize('leafquality:approve'), validate(us027.approveLeafParameterSchema), lqc.approveParameter);
router.post('/parameters/:id/reject', authorize('leafquality:approve'), validate(us027.rejectLeafParameterSchema), lqc.rejectParameter);

export default router;
