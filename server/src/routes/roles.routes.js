// Roles & permissions – US-002/008 (ESPTSCMS-74). ADM only.
import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { rolePermissionsSchema } from '../validation/schemas.js';
import * as roles from '../controllers/roles.controller.js';

const router = Router();

router.get('/', authorize('role:read'), roles.listRoles);
router.put('/:role/permissions', authorize('role:update'), validate(rolePermissionsSchema), roles.updateRolePermissions);
router.post('/:role/reset', authorize('role:update'), roles.resetRolePermissions);

export default router;
