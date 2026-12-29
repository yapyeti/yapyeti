# Communities (Baileys)

All routes are `/community/<name>/:instanceName`, take the usual `apikey` header and work only on Baileys
instances (400 on the others). A GET reads its data from the query, the rest from a JSON body.

**Nothing here has a cap.** Creating communities or groups and adding or approving people does not go through
the send limits. WhatsApp punishes both when done in bulk: space them out on the caller side.

```bash
curl -X POST "$URL/community/create/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"subject":"Neighbours","description":"News of the building"}'
curl "$URL/community/find/$INSTANCE?communityJid=120363000000000001@g.us" -H "apikey: $KEY"
```

`C` stands for `120363000000000001@g.us` (the community) and `G` for `120363000000000002@g.us` (a group).

| Route | Example | Answer |
|---|---|---|
| POST `create` | `{"subject":"Neighbours","description":"News"}` | `{created, community, warning?}` |
| GET `find` | `?communityJid=C` | Community data and participants, with `joinApprovalMode` and `allowNonAdminSubGroupCreation` |
| GET `fetchAll` | no data | Communities this number is in, each one as in `find` |
| GET `linkedGroups` | `?communityJid=C` (also takes one of its groups) | `{communityJid, isCommunity, linkedGroups}` |
| POST `linkGroup` | `{"communityJid":"C","groupJid":"G"}` | `{communityJid, groupJid, linked}` |
| POST `unlinkGroup` | `{"communityJid":"C","groupJid":"G"}` | `{communityJid, groupJid, linked}` |
| POST `createGroup` | `{"communityJid":"C","subject":"Stairway A","participants":["34600000001"]}` | `{created, group, notAdded, warning?}` |
| GET `inviteCode` | `?communityJid=C` | `{inviteUrl, inviteCode}` |
| POST `revokeInviteCode` | `{"communityJid":"C"}` | The new link |
| GET `inviteInfo` | `?inviteCode=AbCdEfGhIjKlMnOpQrStUv` | Community data, with what the invite says |
| POST `acceptInviteCode` | `{"inviteCode":"AbCdEfGhIjKlMnOpQrStUv"}` | `{requested, communityJid}` |
| POST `acceptPrivateInvite` | `{"communityJid":"C","inviteCode":"AbCdEfGhIjKlMnOpQrStUv","inviteExpiration":1900000000,"inviter":"34600000001"}` | `{requested, communityJid}` |
| POST `revokePrivateInvite` | `{"communityJid":"C","participant":"34600000001"}` | `{revoked}` |
| GET `participants` | `?communityJid=C` | `{participants}` |
| POST `updateParticipant` | `{"communityJid":"C","action":"add","participants":["34600000001"]}` | `{participants:[{jid, status}]}` |
| GET `joinRequests` | `?communityJid=C` | `{requests}`: see [Requests to join](join-requests.md#communities) |
| POST `updateJoinRequests` | `{"communityJid":"C","action":"approve","participants":["34600000001"]}` | `{allDone, participants:[{jid, lid, phoneNumber, status, done, reason}]}` |
| POST `updateSubject` | `{"communityJid":"C","subject":"Neighbours 12"}` | `{update}` |
| POST `updateDescription` | `{"communityJid":"C","description":"News"}` (empty removes it) | `{update}` |
| POST `updateSetting` | `{"communityJid":"C","action":"not_allow_non_admin_sub_group_creation"}` | `{update}` |
| POST `updateMemberAddMode` | `{"communityJid":"C","mode":"admin_add"}` | Always 400: see [below](#who-gets-in-and-who-adds-groups) |
| POST `updateJoinApproval` | `{"communityJid":"C","mode":"on"}` | Always 400: see [below](#who-gets-in-and-who-adds-groups) |
| POST `toggleEphemeral` | `{"communityJid":"C","expiration":86400}` | `{update}` |
| DELETE `leave` | `{"communityJid":"C"}` | `{communityJid, leave}` |
| DELETE `deactivate` | `{"communityJid":"C"}` | `{communityJid, deactivated}` |

Other values: `updateParticipant` takes `add`, `remove`, `promote`, `demote`. `updateJoinRequests` takes `approve`,
`reject`. `updateSetting` takes `allow_non_admin_sub_group_creation`, `not_allow_non_admin_sub_group_creation`.
`expiration` takes 0, 86400, 604800, 7776000.

The examples use these:

```bash
URL=http://localhost:8080
INSTANCE=support
KEY='the key of the instance'
```

## Who gets in and who adds groups

| Field | `true` | `false` | `null` |
|---|---|---|---|
| `joinApprovalMode` | An administrator approves whoever joins | WhatsApp gives another mode | WhatsApp did not say it. WhatsApp Web takes this as no approval |
| `allowNonAdminSubGroupCreation` | Everyone can add groups | Only administrators can: WhatsApp leaves the mark out | It could not be read, or it is the preview of an invite |

* **`find`, `fetchAll`, `inviteInfo` and the `community` of `create` read them the same way.** The preview of an invite
  carries less: WhatsApp Web does not expect either field there, so in `inviteInfo` both can be `null`. Once in the
  community, use `find`.
* **Only administrators add groups:** `updateSetting` with `not_allow_non_admin_sub_group_creation`.
  `allow_non_admin_sub_group_creation` opens it to everyone, which is what `create` asks for. `update: success` means
  that WhatsApp did not refuse: confirm it with `find`.
* **Approval is set when the community is created.** `create` always asks for it. WhatsApp Web has no option to
  change it later, and both requests tried failed. To approve whoever is waiting, use `joinRequests` and `updateJoinRequests`.
* **The settings of a plain group do not exist in a community.** `updateJoinApproval`, `updateMemberAddMode` and
  `updateSetting` with `announcement`, `not_announcement`, `locked` or `unlocked` answer 400 at once, say what to use
  and send nothing. Members who are not administrators cannot edit the details of a community. For the
  groups inside, use `/group/updateSetting`, `/group/updateMemberAddMode` and `/group/updateJoinApproval`. The
  announcements group is the exception: WhatsApp refused `locked` there.

What this rests on:

| | |
|---|---|
| Measured on a real account | After `create`, which asks for approval, the former `joinApprovalMode` said `false`. In a community WhatsApp refused `locked`, `updateMemberAddMode` and the approval request of the plain groups, and did not answer the one of `updateJoinApproval`. In its announcements group it refused `locked`. `create`, `find` and `fetchAll` carry both fields and agree. `updateSetting` changed who adds groups both ways, and the next read said so. `inviteInfo` gave `null` in both. A community for which WhatsApp does not send the approval gave `null` |
| Read in WhatsApp Web, tested only against a simulated WhatsApp | That a community has none of the settings refused here |
| Untested | `toggleEphemeral` in a community, and a `joinApprovalMode` of `false`, not seen on a real account |

Two places still give the `joinApprovalMode` of Baileys, which says `false` for a community that asks for approval:

* **The `groups.update` event.** It is raised by `fetchAll`, by `/group/fetchAllGroups`, and by Baileys itself when
  WhatsApp tells it to read the groups or communities again.
* **`GET /group/inviteInfo`** with the invite of a community. Use `/community/inviteInfo`.

## What to know before calling

* **`created: true` with `warning`:** WhatsApp accepted it but the new group could not be read. Look for it with
  `fetchAll` before creating another.
* **`linked`:** read from the group once, after WhatsApp accepts the change. `null` means it could not be read.
  Baileys drops the answer of WhatsApp to a link; this API reads it, so a refused group returns an error.
* **`status` per person:** `200` is done; any other value is the WhatsApp code for that person, with HTTP 201. In
  `updateJoinRequests` it can be `unknown`: WhatsApp did not name that person. `done` and `reason` say it in words.
* **`updateParticipant` with `remove`** also takes the person out of the groups of the community.
* **`requested: true`:** if the community asks for approval, as those made with `create` do, joining still needs an
  administrator.
  `communityJid` can be `null`: Baileys does not read every form of the answer.

## Leaving and deactivating

* **`deactivate` is permanent.** WhatsApp has no way back, and afterwards `find` answers 404. This API first reads the
  community, and answers 400 without sending anything if it is a plain group, a group of a community, or this account
  is not its owner, which WhatsApp marks as `superadmin`. Being an administrator, or the creator, is not enough.
* `deactivated: true` means that WhatsApp no longer finds it. `null`: WhatsApp did not refuse, but it could not be
  confirmed. Check with `find`.
* The mark of the owner, `superadmin`, is measured on a real account: `deactivate` found it and worked.
* What happens to the linked groups is untested. WhatsApp seems to unlink them, not to delete them.
* **The owner cannot `leave`:** WhatsApp does not answer. This API says so with a 400 and sends nothing; use `deactivate`.
* Both wait at most 15 seconds for each answer. After a 504 with `outcomeUnknown: true`, check
  with `find` before repeating. An error with `nothingSent: true` changed nothing.

## Errors

Nothing is retried. If WhatsApp refuses a link because of its temporary limit, that reason comes back and the
next attempt is up to the caller.

```json
{ "status": 400, "error": "WhatsApp Error",
  "response": { "message": ["Error linking group", { "code": 403, "reason": "forbidden" }] } }
```

HTTP codes are in [message-context-and-catalog.md](message-context-and-catalog.md). With `outcomeUnknown: true`
the change may have been applied: check before repeating it.
