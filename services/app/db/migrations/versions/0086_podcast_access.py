"""Retain podcast access for existing accounts; new accounts opt in."""

import sqlalchemy as sa
from alembic import op

revision = "0086_podcast_access"
down_revision = "0085_podcast_categories"
branch_labels = depends_on = None


def upgrade():
    op.add_column("users", sa.Column("avatar", sa.Text()))
    op.add_column(
        "users", sa.Column("podcast_access", sa.Boolean(), nullable=False, server_default=sa.true())
    )
    op.alter_column("users", "podcast_access", server_default=sa.false())


def downgrade():
    op.drop_column("users", "avatar")
    op.drop_column("users", "podcast_access")
