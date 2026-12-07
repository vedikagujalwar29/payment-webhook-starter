# Technical Notes: Duplicate Payment Webhook Fix

## Problem
Payment providers may send the same webhook event multiple times.
This can cause duplicate records or processing errors.

## Root Cause
The application did not handle MongoDB duplicate-key errors
separately from other database errors.

## Solution
- Enforced uniqueness on providerEventId.
- Added handling for MongoDB error code 11000.
- Returned HTTP 200 for duplicate events.
- Preserved existing error handling for other failures.

## Testing
All three automated tests passed:
- Valid first-time event
- Missing event ID
- Duplicate webhook event