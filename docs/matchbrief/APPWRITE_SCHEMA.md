# Appwrite schema

## Safety boundary

- Database ID: `matchbrief`
- All collection IDs start with `mb_`
- Never apply this schema to the AI Council database or `council-core`
- The provisioning script refuses any database other than `matchbrief`
- The provisioning script is additive and dry-run by default

Source of truth: [`marketplace/appwrite/schema.json`](../../marketplace/appwrite/schema.json).

## Collections

| Collection | Purpose | Read | Write |
| --- | --- | --- | --- |
| `mb_profiles` | User role profile | Owner | Owner |
| `mb_providers` | Private provider profile and business contact | Owner | Owner |
| `mb_provider_directory` | Public verified provider projection | Anyone | Server only |
| `mb_buyer_requests` | Contact-free buyer brief | Buyer owner | Buyer owner |
| `mb_request_contacts` | Private buyer contact | Buyer owner | Buyer owner |
| `mb_matches` | Buyer match results and explanations | Buyer owner | Server only |
| `mb_provider_opportunities` | Anonymised provider opportunity | Provider owner | Server only |
| `mb_intro_requests` | Interest and decision state | Buyer + provider | Server only |
| `mb_intro_shares` | Approved contact share | Buyer + approved provider | Server only |
| `mb_memberships` | Plan allowance | Provider owner | Server only |
| `mb_abuse_reports` | Abuse reports | Reporter owner | Reporter create only |
| `mb_contact_messages` | Contact form | Server only | Anyone can create |
| `mb_audit_log` | Audit events | Server/admin function | Server only |
| `mb_rate_limits` | Server rate limits | Server only | Server only |

## Permission model

Collection permissions are the outer bound. Document security is enabled on every collection, and the protected function writes document-level read permissions for the specific user IDs.

- Public directory: collection `read("any")`, no client create/update/delete.
- Private records: collection `read("users")` plus document `read("user:<id>")`.
- Contact messages: `create("any")`, no read.
- Audit and rate limits: no client permissions.
- Intro shares: server-created with read permission only for the buyer and the approved provider.

## Key attributes

### Provider directory

No contact fields. The public projection includes name, slug, tagline, description, website, categories, capabilities, budget bands, timelines, coverage, regions, languages, availability, team size, founded year and verification status.

### Buyer request

No contact fields. Includes the structured brief, consent version and status.

### Request contact

`contactName`, `contactEmail`, `contactPhone`, `contactRole`, `companyName`, `consentVersion`. Owner-only.

### Intro share

`contactName`, `contactEmail`, `contactPhone`, `companyName`, `consentVersion`, `approvedAt`. Buyer + approved provider read only. This is the only collection where a provider can read buyer contact data.

### Provider opportunity

`briefJson`, score, reasons, uncertainties and status. No contact fields and no buyer user ID.

## Indexes

Important unique indexes:

- `mb_providers.ownerUserId`
- `mb_providers.slug`
- `mb_provider_directory.slug`
- `mb_request_contacts.requestId`
- `mb_memberships.providerUserId`
- `mb_rate_limits.key`

Key indexes cover ownership, request, provider, status and creation-time queries. Array indexes cover directory categories, regions and languages.

## Provisioning

Dry run:

```sh
node scripts/provision-matchbrief-appwrite.mjs
```

Apply (owner-only, after quota verification and acknowledgement):

```sh
export APPWRITE_ENDPOINT="https://cloud.appwrite.io/v1"
export APPWRITE_PROJECT_ID="..."
export APPWRITE_API_KEY="..."
export MATCHBRIEF_PROVISION_ACK="create-separate-matchbrief-db-only"
node scripts/provision-matchbrief-appwrite.mjs --apply
```

The script:

- creates the database only if it does not exist
- creates `mb_*` collections only if they do not exist
- adds missing attributes and indexes
- waits for attributes to become available
- never deletes or updates an existing collection
- never prints the API key

## Migration policy

- MatchBrief migrations must be additive and must not touch AI Council tables.
- No destructive migration is allowed without an explicit owner decision and a tested backup.
- Production data changes require a separate review.
- The pilot uses fictitious demo data only.

## Function environment

The protected function needs:

- `APPWRITE_ENDPOINT`
- `APPWRITE_PROJECT_ID`
- `APPWRITE_API_KEY` (server-side only)
- `APPWRITE_DATABASE_ID=matchbrief`
- `MATCHBRIEF_MATCH_ENABLED`
- `MATCHBRIEF_CONTACT_UNLOCK_ENABLED`
- `MATCHBRIEF_ADMIN_ENABLED`

Every switch defaults to disabled.
