-- Add PENDING status for invited users who haven't set password yet.
-- SRS Report 3 p.88-89: invitation flow requires pending user state.
ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'PENDING';
