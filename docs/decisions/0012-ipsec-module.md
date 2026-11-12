# 0012 Optional IPsec module

- Status: accepted · 2026-11-12

## Context
Part G.8 asks for an optional strongSwan IKEv2 module driven by the profile's `tunnels` list. Sekela's
tunnels to CBE exist on paper only (no SA is up, production never calls CBE Birr), so the module must
never change the Sekela migration, and it must be safe to run twice.

## Decision
- `CONFIGURE_IPSEC`, `CHECK_IPSEC` and `DISABLE_IPSEC` manage marked blocks (`# BEGIN keelson <name>`)
  in `/etc/ipsec.conf`, `/etc/ipsec.secrets` (600) and `/etc/hosts`, written in place so bind-mounted
  files work, and one SNAT rule per remote host tagged `keelson-<name>`; rules for hosts no longer listed
  are removed. Rules are persisted with netfilter-persistent.
- The PSK is a Keelson secret read in memory and sent only in the script payload; it is redacted from
  output.
- The Lightsail firewall gets UDP 500/4500 for the peer's /32 only, through `OpenInstancePublicPorts` /
  `CloseInstancePublicPorts`, so other rules stay. `PutInstancePublicPorts` (used by CREATE_INSTANCE)
  replaces every rule, which is why tunnels are configured after the instance exists.
- The plan adds `CONFIGURE_IPSEC` to Prepare target and `CHECK_IPSEC` to Monitor for each listed
  tunnel. Identity defaults to the profile's static IP. A tunnel that is not `enabled` is configured
  with `auto=add` and left down; its check reports but does not fail.

## Consequences
Sekela's profile keeps `tunnels: []`, so its plan is unchanged. Turning a tunnel on is a profile edit and
a new plan version. Bringing a real SA up needs the partner, so it is an operator check, not a test.
