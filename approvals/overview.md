# Work Item Approvals

**Require sign-off before a work item moves forward, on any work item type: Epic, Feature, User Story, Task, Bug or your own.**

Azure Pipelines has approvals. Azure Boards doesn't. This extension adds them in a few clicks, without custom fields or process changes.

## How it works

1. **A project administrator adds a rule** under *Project settings › Approvals*:
   > When a **Feature** moves to **Active**, **any 1** of the **Architects** team must approve.
   
   Choose the work item type, the state, the approvers (teams or people) and how many must approve: *any 1*, *all*, or *at least N*.
2. **On the work item**, an **Approvals** section shows who must approve and where it stands. Press **Request approval**.
3. **Approvers are told by email**: the request is posted in the work item's Discussion with an @mention, so Azure DevOps sends the email itself.
4. **Approvers press Approve or Reject** on the work item or in **Boards › My Approvals**. Rejecting needs a reason.
5. **The state change is blocked until approved.** Moving the work item into that state without an approval stops the save, with a clear message.

## Features

- Works with **any work item type** and any process (Agile, Scrum, Basic, CMMI, inherited).
- **Teams or people** as approvers; **any 1, all, or at least N** must approve.
- **Blocks the save** of a state change until approved, or only **warns** (your choice per rule).
- **Asks again** if the Title or Description change after approval (optional per rule).
- **My Approvals** page: *Waiting for me*, *I requested*, *Recently decided*, with one-click Approve.
- Every request and decision is a **Discussion comment**: a lasting history of who approved what, and when.
- An **`Approval: Pending / Approved / Rejected` tag** on each work item, for queries, boards and dashboards (optional).
- Runs on **Azure DevOps Services** and **Azure DevOps Server 2020 or later**.

## Good to know

- The save is blocked in the **web work item form**. Bulk edits, Excel and the REST API are not stopped by any extension. Every approval is in the Discussion, so changes made without one can still be found.
- Azure DevOps security groups can't be approvers yet. Put the people in a team and use the team.
- Approval records are stored in the extension's own storage in your organization. Nothing leaves Azure DevOps.

## Get started

1. Install the extension in your organization.
2. Open **Project settings › Approvals** and press **New rule**.
3. Open a work item of that type: the **Approvals** section is on the form.
