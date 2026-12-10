# Client Intelligence

Use **Exclude** to select clients, auth backend types or individual mounts,
roles on a particular mount, and source IPs. Apply the selections to update
the dashboard, client details and exports; clear them in the same popup.
Exclusions last until the page is reloaded and do not delete stored data.
They are limited to 200 selections per category and to a combined request size;
the popup warns when the limit is reached.

Excluding an IP removes that IP's audit-observed requests and errors, not the
entire client. Vault's own client count is independent of IP traffic and
therefore does not change for IP exclusions alone. When clients, auths or roles
are excluded, the client count is calculated from the available Vault client
export; it is unavailable if that export cannot be read. Vault's monthly
counts are hidden while exclusions are active because they cannot be filtered.
Audit totals are recorded per entity, not per auth mount. If an entity shares
multiple mounts, excluding any of its auth methods or roles hides the whole
entity to avoid attributing its traffic to the wrong mount.
The inventory search, backend, mount and IP filters continue to apply to the
client list and its exports; dashboard exclusions apply to all panels.

**Export View** downloads the filtered inventory as CSV or JSON, or as a
standalone HTML report containing audit request and auth backend graphs.
The graphs use dashboard exclusions and the selected time range; the table
also uses the inventory filters. The report notes partial audit coverage and
whether Vault client activity is unavailable.

Select an observed client and open **Audits** to see its recent audit events,
including the request path, operation, time, source IP and observed error status.
The list contains at most 25 events within the selected time range and only
events still available from the configured audit source. Open **Audit Logs**
for the wider audit view.

Client Intelligence stores request aggregates on disk; it does not retain
individual audit events for long-term access.

For unauthenticated traffic, the inventory can show login methods and mounts
attempted from the source IP when they appear in the recent audit buffer and
the current user can list the auth mounts. This is not a verified client
identity: multiple clients or unrelated requests may share an IP. The backend
remains Unknown in charts and filters, and attempts disappear when their audit
events leave the buffer. Other unauthenticated requests may not target an auth
method at all.
