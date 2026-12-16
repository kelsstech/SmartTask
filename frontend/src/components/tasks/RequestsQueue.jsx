import {
  canApproveRequest,
  canCancelRequest,
  REQUEST_TYPES,
} from '../../utils/taskPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import EmptyState from '../EmptyState.jsx';
import SectionCard from '../SectionCard.jsx';
import './RequestsQueue.css';

const REQUEST_TYPE_LABELS = {
  [REQUEST_TYPES.TASK_CREATION]: 'Task Creation Request',
  [REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE]: 'Deadline / Priority Change',
  [REQUEST_TYPES.TASK_DELETION]: 'Task Deletion Request',
  [REQUEST_TYPES.TASK_REASSIGNMENT]: 'Task Reassignment Request',
};

const REQUEST_STATUS_META = {
  pending: { label: 'Pending Review', variant: 'amber' },
  approved: { label: 'Approved', variant: 'green' },
  rejected: { label: 'Rejected', variant: 'red' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
};

function formatDate(dateString) {
  if (!dateString) return null;
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

function RequestRow({ request, currentRole, mode }) {
  const statusMeta =
    REQUEST_STATUS_META[request.status] || REQUEST_STATUS_META.pending;
  const typeLabel =
    REQUEST_TYPE_LABELS[request.requestType] || 'Task Request';
  const showApproveActions =
    mode === 'decision' && canApproveRequest(request, currentRole);
  const showCancelAction =
    mode === 'submitted' && canCancelRequest(request, currentRole);

  return (
    <li className="st-request-row">
      <div className="st-request-row__main">
        <div className="st-request-row__badges">
          <span className="st-request-row__id">{request.id}</span>
          <Badge variant="neutral">{typeLabel}</Badge>
          <Badge variant={statusMeta.variant} dot>
            {statusMeta.label}
          </Badge>
          <Badge variant="neutral">{request.scopeLabel}</Badge>
        </div>

        <div className="st-request-row__title">
          {request.taskId ? `${request.taskId}: ` : ''}
          {request.taskTitle}
        </div>

        <p className="st-request-row__summary">
          {request.summary || request.requesterReason}
        </p>

        <div className="st-request-row__meta">
          <span>Requested by: {request.requesterName}</span>
          {request.proposedAssigneeName ? (
            <span>Proposed Assignee: {request.proposedAssigneeName}</span>
          ) : null}
          {request.requesterReason &&
          request.requesterReason !== request.summary ? (
            <span>Reason: {request.requesterReason}</span>
          ) : null}
          {request.proposedPriority ? (
            <span>Proposed Priority: {request.proposedPriority}</span>
          ) : null}
          {request.requestType === REQUEST_TYPES.TASK_CREATION ? (
            <span className="tabular-nums">
              Proposed Due:{' '}
              {request.proposedDueDate
                ? formatDate(request.proposedDueDate)
                : 'No Deadline'}
            </span>
          ) : request.proposedDueDate ? (
            <span className="tabular-nums">
              Proposed Due: {formatDate(request.proposedDueDate)}
            </span>
          ) : null}
        </div>
      </div>

      <div className="st-request-row__actions">
        {showApproveActions ? (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled
              title="Request approval workflow opens in Phase 2"
            >
              Approve (Phase 2)
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled
              title="Request rejection workflow opens in Phase 2"
            >
              Reject (Phase 2)
            </Button>
          </>
        ) : null}

        {showCancelAction ? (
          <Button
            variant="secondary"
            size="sm"
            disabled
            title="Self-cancellation of pending requests opens in Phase 2 (history preserved)"
          >
            Cancel Request (Phase 2)
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function RequestsQueue({
  currentRole,
  awaitingDecision,
  submittedByMe,
}) {
  const hasApprovalRole =
    currentRole.id === 'team_leader' ||
    currentRole.id === 'project_leader' ||
    currentRole.id === 'co_leader';

  if (currentRole.id === 'individual_user') {
    return (
      <SectionCard
        title="Requests & Approvals"
        subtitle="Personal Solo Workspace tasks do not require approval"
      >
        <EmptyState
          icon="shield"
          title="No approval requests for Individual User"
          description="Individual Users manage their personal tasks directly in Solo Workspace. Team and project request queues appear only when you belong to a team or project."
        />
      </SectionCard>
    );
  }

  return (
    <div className="st-requests-queue">
      {hasApprovalRole ? (
        <SectionCard
          title="Awaiting Your Authorized Decision"
          subtitle="Pending requests from other users within your authorized approval scope"
          action={
            <Badge variant={awaitingDecision.length ? 'amber' : 'neutral'}>
              {awaitingDecision.length} awaiting
            </Badge>
          }
          flushBody
        >
          {awaitingDecision.length ? (
            <ul className="st-requests-list">
              {awaitingDecision.map((request) => (
                <RequestRow
                  key={request.id}
                  request={request}
                  currentRole={currentRole}
                  mode="decision"
                />
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="check"
              title="No requests awaiting your decision"
              description="Only pending requests within your authorized scope (excluding your own requests) appear here."
            />
          )}

          <p className="st-requests-note">
            Self-approval is disabled for all roles. Project Leaders review
            initial task creation in assigned projects; Authorized Co-Leaders
            review delegated categories only.
          </p>
        </SectionCard>
      ) : null}

      <SectionCard
        title="Your Submitted Requests"
        subtitle="Pending requests and preserved historical outcomes submitted by this role"
        action={
          <Badge variant="neutral">{submittedByMe.length} total</Badge>
        }
        flushBody
      >
        {submittedByMe.length ? (
          <ul className="st-requests-list">
            {submittedByMe.map((request) => (
              <RequestRow
                key={request.id}
                request={request}
                currentRole={currentRole}
                mode="submitted"
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            icon="tasks"
            title="No submitted requests"
            description="Task creation, deadline/priority change, and task deletion requests submitted by this role will appear here with preserved status history."
          />
        )}

        <p className="st-requests-note">
          Requesters may cancel their own pending requests before an authorized
          approver acts. Cancelled and resolved requests remain visible in
          history.
        </p>
      </SectionCard>
    </div>
  );
}

export default RequestsQueue;
