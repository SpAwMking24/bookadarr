"""Shared magazine subscriptions and issue watermarks."""

import sqlalchemy as sa
from alembic import op

revision = "0087_magazine_subscriptions"
down_revision = "0086_podcast_access"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "magazine_subscriptions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("publication", sa.String(100), nullable=False, unique=True),
        sa.Column("last_issue", sa.Integer(), nullable=False),
        sa.Column("next_check", sa.DateTime(timezone=True), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True)),
        sa.Column("last_error", sa.Text()),
    )


def downgrade():
    op.drop_table("magazine_subscriptions")
