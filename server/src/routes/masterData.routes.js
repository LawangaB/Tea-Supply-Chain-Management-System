// Master data with draft -> Management approval – US-007 (ESPTSCMS-73).
// :type = grades | tea-parameters | tolerances | units (anything else -> 404). Green-leaf rules: /leaf-quality/parameters.
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import * as md from '../controllers/masterData.controller.js';

const router = Router();

router.get('/:type', authorize('masterdata:read'), md.list);
router.get('/:type/:id', authorize('masterdata:read'), md.get);
router.post('/:type', authorize('masterdata:propose'), md.propose);
router.patch('/:type/:id', authorize('masterdata:propose'), md.updateDraftItem);
router.post('/:type/:id/approve', authorize('masterdata:approve'), md.approve);
router.post('/:type/:id/reject', authorize('masterdata:approve'), md.reject);

export default router;
