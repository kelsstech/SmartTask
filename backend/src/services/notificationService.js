const { withRepeatableReadTransaction } = require('../database/knex');
const {
  authFail,
  normalizeActorContext,
  parsePositiveIntId,
  runReadAuthorization,
} = require('./authorizationService');
const {
  parseNotificationId,
  validateListNotificationsQuery,
} = require('../validators/notificationValidators');

const NOTIFICATION_TYPE_MAX = 64;
const ENTITY_TYPE_MAX = 64;
const IDEMPOTENCY_KEY_MAX = 128;
const TITLE_MAX = 200;

function serializeIsoTimestamp(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function isDuplicateIdempotencyError(error) {
  if (!error) return false;
  const code = error.code || error?.cause?.code;
  const errno = error.errno || error?.cause?.errno;
  if (code !== 'ER_DUP_ENTRY' && errno !== 1062) {
    return false;
  }
  const msg = String(error.sqlMessage || error.message || '');
  return !msg || msg.includes('uq_notifications_recipient_idempotency') || msg.includes('ER_DUP_ENTRY');
}

function validateNotificationInput({
  recipientUserId,
  actorUserId = null,
  notificationType,
  entityType,
  entityId,
  idempotencyKey,
  title,
  body,
}) {
  const recipientCheck = parsePositiveIntId(recipientUserId, 'Recipient User ID');
  if (!recipientCheck.ok) {
    throw new Error(recipientCheck.message);
  }

  let normalizedActorId = null;
  if (actorUserId !== null && actorUserId !== undefined) {
    const actorCheck = parsePositiveIntId(actorUserId, 'Actor User ID');
    if (!actorCheck.ok) {
      throw new Error(actorCheck.message);
    }
    normalizedActorId = actorCheck.value;
  }

  const entityIdCheck = parsePositiveIntId(entityId, 'Entity ID');
  if (!entityIdCheck.ok) {
    throw new Error(entityIdCheck.message);
  }

  const cleanType = typeof notificationType === 'string' ? notificationType.trim() : '';
  const cleanEntityType = typeof entityType === 'string' ? entityType.trim() : '';
  const cleanKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanBody = typeof body === 'string' ? body.trim() : '';

  if (!cleanType || cleanType.length > NOTIFICATION_TYPE_MAX) {
    throw new Error('notificationType must be 1–64 characters.');
  }
  if (!cleanEntityType || cleanEntityType.length > ENTITY_TYPE_MAX) {
    throw new Error('entityType must be 1–64 characters.');
  }
  if (!cleanKey || cleanKey.length > IDEMPOTENCY_KEY_MAX) {
    throw new Error('idempotencyKey must be 1–128 characters.');
  }
  if (!cleanTitle || cleanTitle.length > TITLE_MAX) {
    throw new Error('title must be 1–200 characters.');
  }
  if (!cleanBody) {
    throw new Error('body is required.');
  }

  return {
    recipient_user_id: recipientCheck.value,
    actor_user_id: normalizedActorId,
    notification_type: cleanType,
    entity_type: cleanEntityType,
    entity_id: entityIdCheck.value,
    idempotency_key: cleanKey,
    title: cleanTitle,
    body: cleanBody,
  };
}

function serializeNotification(row) {
  return {
    id: Number(row.id),
    recipientUserId: Number(row.recipient_user_id),
    actorUserId:
      row.actor_user_id === null || row.actor_user_id === undefined
        ? null
        : Number(row.actor_user_id),
    actorDisplayName: row.actor_display_name || null,
    actorUsername: row.actor_username || null,
    notificationType: row.notification_type,
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    title: row.title,
    body: row.body,
    isRead: Boolean(row.is_read),
    readAt: serializeIsoTimestamp(row.read_at),
    createdAt: serializeIsoTimestamp(row.created_at),
  };
}

/**
 * Inserts an in-app notification inside an active transaction or DB handle,
 * enforcing per-recipient idempotency via `uq_notifications_recipient_idempotency`.
 */
async function createNotification(dbOrTrx, input) {
  if (!dbOrTrx) {
    throw new Error('Database or transaction handle is required.');
  }

  const record = validateNotificationInput(input);

  const existing = await dbOrTrx('notifications')
    .select('id')
    .where({
      recipient_user_id: record.recipient_user_id,
      idempotency_key: record.idempotency_key,
    })
    .first();

  if (existing) {
    return {
      ok: true,
      created: false,
      deduplicated: true,
      id: Number(existing.id),
    };
  }

  try {
    const [insertedId] = await dbOrTrx('notifications').insert({
      ...record,
      is_read: 0,
      read_at: null,
    });

    return {
      ok: true,
      created: true,
      deduplicated: false,
      id: Number(insertedId),
    };
  } catch (error) {
    if (isDuplicateIdempotencyError(error)) {
      return {
        ok: true,
        created: false,
        deduplicated: true,
        id: null,
      };
    }
    throw error;
  }
}

async function listUserNotifications(
  { actorUser, query = {} },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const queryCheck = validateListNotificationsQuery(query);
  if (!queryCheck.ok) {
    return queryCheck;
  }
  const { status, notificationType, entityType, limit, offset } = queryCheck.value;

  return runReadAuthorization(
    async (db) => {
      const baseWhere = {
        'n.recipient_user_id': actorCheck.userId,
      };
      if (status === 'unread') {
        baseWhere['n.is_read'] = 0;
      } else if (status === 'read') {
        baseWhere['n.is_read'] = 1;
      }
      if (notificationType) {
        baseWhere['n.notification_type'] = notificationType;
      }
      if (entityType) {
        baseWhere['n.entity_type'] = entityType;
      }

      const allMatchingRows = await db('notifications as n')
        .leftJoin('users as actor', 'actor.id', 'n.actor_user_id')
        .select(
          'n.id',
          'n.recipient_user_id',
          'n.actor_user_id',
          'n.notification_type',
          'n.entity_type',
          'n.entity_id',
          'n.title',
          'n.body',
          'n.is_read',
          'n.read_at',
          'n.created_at',
          'actor.display_name as actor_display_name',
          'actor.username as actor_username',
        )
        .where(baseWhere)
        .orderBy('n.created_at', 'desc')
        .orderBy('n.id', 'desc');

      const unreadRows = await db('notifications')
        .select('id')
        .where({
          recipient_user_id: actorCheck.userId,
          is_read: 0,
        });

      const totalCount = allMatchingRows.length;
      const pageRows = allMatchingRows.slice(offset, offset + limit);

      return {
        ok: true,
        status: 200,
        notifications: pageRows.map(serializeNotification),
        unreadCount: unreadRows.length,
        pagination: {
          limit,
          offset,
          totalCount,
          hasMore: offset + pageRows.length < totalCount,
        },
      };
    },
    { dbOverride },
  );
}

async function getUnreadNotificationCount(
  { actorUser },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  return runReadAuthorization(
    async (db) => {
      const unreadRows = await db('notifications')
        .select('id')
        .where({
          recipient_user_id: actorCheck.userId,
          is_read: 0,
        });

      return {
        ok: true,
        status: 200,
        unreadCount: unreadRows.length,
      };
    },
    { dbOverride },
  );
}

async function markNotificationAsRead(
  { actorUser, notificationId },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  const idCheck = parseNotificationId(notificationId);
  if (!idCheck.ok) {
    return idCheck;
  }

  return withRepeatableReadTransaction(async (trx) => {
    const existing = await trx('notifications')
      .select('*')
      .where({
        id: idCheck.value,
        recipient_user_id: actorCheck.userId,
      })
      .forUpdate()
      .first();

    if (!existing) {
      return authFail(
        404,
        'NOTIFICATION_NOT_FOUND',
        'Notification was not found.',
      );
    }

    let changed = false;
    if (!existing.is_read) {
      await trx('notifications')
        .where({
          id: existing.id,
          recipient_user_id: actorCheck.userId,
          is_read: 0,
        })
        .update({
          is_read: 1,
          read_at: trx.fn.now(3),
        });
      changed = true;
    }

    const updated = await trx('notifications as n')
      .leftJoin('users as actor', 'actor.id', 'n.actor_user_id')
      .select(
        'n.id',
        'n.recipient_user_id',
        'n.actor_user_id',
        'n.notification_type',
        'n.entity_type',
        'n.entity_id',
        'n.title',
        'n.body',
        'n.is_read',
        'n.read_at',
        'n.created_at',
        'actor.display_name as actor_display_name',
        'actor.username as actor_username',
      )
      .where({
        'n.id': existing.id,
        'n.recipient_user_id': actorCheck.userId,
      })
      .first();

    const remainingUnread = await trx('notifications')
      .select('id')
      .where({
        recipient_user_id: actorCheck.userId,
        is_read: 0,
      });

    return {
      ok: true,
      status: 200,
      changed,
      notification: serializeNotification(updated),
      unreadCount: remainingUnread.length,
    };
  }, dbOverride);
}

async function markAllNotificationsAsRead(
  { actorUser },
  { dbOverride = null } = {},
) {
  const actorCheck = normalizeActorContext(actorUser);
  if (!actorCheck.ok) {
    return actorCheck;
  }

  return withRepeatableReadTransaction(async (trx) => {
    const unreadRows = await trx('notifications')
      .select('id')
      .where({
        recipient_user_id: actorCheck.userId,
        is_read: 0,
      })
      .orderBy('id', 'asc')
      .forUpdate();

    let updatedCount = 0;
    if (unreadRows.length > 0) {
      await trx('notifications')
        .where({
          recipient_user_id: actorCheck.userId,
          is_read: 0,
        })
        .update({
          is_read: 1,
          read_at: trx.fn.now(3),
        });
      updatedCount = unreadRows.length;
    }

    return {
      ok: true,
      status: 200,
      updatedCount,
      unreadCount: 0,
    };
  }, dbOverride);
}

module.exports = {
  createNotification,
  getUnreadNotificationCount,
  listUserNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  serializeNotification,
  validateNotificationInput,
};
