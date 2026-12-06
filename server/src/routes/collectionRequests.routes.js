// Collection requests and scheduling – US-019 (ESPTSCMS-19, ESPTSCMS-41).
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  cancelCollectionRequestSchema, createCollectionRequestSchema, scheduleCollectionRequestSchema,
} from '../validation/schemas.js';
import * as cr from '../controllers/collectionRequests.controller.js';

const router = Router();

router.get('/', authorize('collectionrequest:read'), cr.listRequests);
router.get('/options', authorize('collectionrequest:schedule'), cr.scheduleOptions); // before /:id
router.get('/:id', authorize('collectionrequest:read'), cr.getRequest);
router.post('/', authorize('collectionrequest:create'), validate(createCollectionRequestSchema), cr.createRequest);
router.post('/:id/schedule', authorize('collectionrequest:schedule'), validate(scheduleCollectionRequestSchema), cr.scheduleRequest);
router.post('/:id/cancel', authorize('collectionrequest:create'), validate(cancelCollectionRequestSchema), cr.cancelRequest);

export default router;
