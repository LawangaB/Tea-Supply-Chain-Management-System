// Factory receipt of green-leaf batches – US-023 (ESPTSCMS-21, ESPTSCMS-45).
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { confirmFactoryReceiptSchema, resolveFactoryReceiptSchema } from '../validation/schemas.js';
import * as fr from '../controllers/factoryReceipts.controller.js';

const router = Router();

router.get('/incoming', authorize('factoryreceipt:read'), fr.listIncoming);
router.get('/options', authorize('factoryreceipt:read'), fr.receiptOptions);
router.post('/incoming/:batchId', authorize('factoryreceipt:confirm'), validate(confirmFactoryReceiptSchema), fr.confirmReceipt);
router.get('/', authorize('factoryreceipt:read'), fr.listReceipts);
router.post('/:id/resolve', authorize('factoryreceipt:review'), validate(resolveFactoryReceiptSchema), fr.resolveReceipt);

export default router;
