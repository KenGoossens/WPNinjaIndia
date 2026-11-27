# Intune Device Status Agent

A conversational agent that answers read-only questions about the status of devices managed by Microsoft Intune.

## Language

### Devices

**Device**:
A device enrolled in and managed by Intune. A directory-only (Entra ID) device record that is not enrolled is not a Device; the agent reports it as "not managed by Intune".
_Avoid_: Machine, endpoint, Entra device, Azure AD device

**Primary User**:
The person Intune records as the main user of a Device; a Device can be looked up by its Primary User's email address.
_Avoid_: Owner, assigned user, enrolled-by user

**Fleet**:
All Devices in the tenant, considered together when a question is about many Devices rather than one.
_Avoid_: Estate, inventory, all machines

### Status

**Device Status**:
The set of facts the agent reports about a Device: Compliance State, Last Check-in, OS and version, Primary User, Encryption, and any Failing Policies.
_Avoid_: Health, device state, device info

**Compliance State**:
Intune's verdict on whether a Device meets its assigned compliance policies: compliant, noncompliant, in grace period, or unknown.
_Avoid_: Compliance status, healthy/unhealthy

**Last Check-in**:
The most recent moment a Device synced with Intune.
_Avoid_: Last seen, last contact, last sync

**Stale Device**:
A Device whose Last Check-in is more than 7 days ago, so its other status facts can no longer be trusted as current.
_Avoid_: Inactive, offline, dead device

**Failing Policy**:
A compliance policy assigned to a Device that the Device does not currently satisfy; the reason a Device is noncompliant.
_Avoid_: Violation, broken policy, error

**Encryption**:
Whether a Device's disk is encrypted (BitLocker on Windows).
_Avoid_: BitLocker status (too platform-specific)
