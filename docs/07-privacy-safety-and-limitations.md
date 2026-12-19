# 07 — Privacy, safety, and limitations

## Data minimization

- Do not collect names, phone numbers, photos, identity documents, or unnecessary free text.
- Store approximate headcount and controlled tags rather than personal profiles.
- Use short-lived, hashed anonymous reporter keys only for rate limiting if needed.
- Set a short retention period for raw reports and document it in the demo/write-up.

## Location privacy

- Exact locations are visible only to an authorized coordinator in the prototype.
- Reporter-facing and shared/public views must not reveal exact locations.
- Do not publish a public map of where people sleep.
- Seed only synthetic locations and clearly label them as synthetic.

## Human oversight

- Reports remain pending until a coordinator reviews them.
- The system recommends and organizes; a human decides whether to dispatch.
- Volunteer safety and local operational procedures remain the responsibility of the organization.
- Do not claim that routes are safe, that every need will be reached, or that Kambal replaces emergency services.

## Algorithm limitations

- Priority weights are configurable heuristics, not validated medical or humanitarian policy.
- Corroboration score is not a probability of truth; multiple reports may not be independent.
- Headcount uses max rather than sum to reduce duplicate inflation, but still needs coordinator review.
- Haversine distance with a detour factor is not road routing or an ETA guarantee.
- A forecast minimum is not a measurement of conditions at an individual's exact location.

## Security for the hackathon prototype

- Do not put coordinator PINs, API keys, AWS credentials, or privileged tokens in frontend code or a public repository.
- Keep coordinator endpoints behind a server-side check, even in a local demo.
- Do not treat an unguessable URL as authentication.
- Use least-privilege IAM policies for Lambda.
- Avoid logging precise locations or raw reporter tokens.

## Language

Prefer “people sleeping rough” or “unsheltered people.” Avoid stigmatizing labels. Explain that the demo uses synthetic data and has no real NGO partner unless one is actually confirmed.
