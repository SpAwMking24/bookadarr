"""Feed passwords, Kindle delivery and format upgrades."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0083_reading_apps_and_upgrades"
down_revision = "0082_user_library_items"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "reader_settings",
        sa.Column(
            "user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("feed_token_hash", sa.String(64)),
        sa.Column("kindle_email", sa.String(254)),
        sa.Column("upgrade_ebooks", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("upgrade_audio", sa.Boolean, nullable=False, server_default=sa.false()),
    )
    op.create_table(
        "mail_settings",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("encrypted", sa.Text, nullable=False),
    )
    op.create_table(
        "library_upgrades",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "owner_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column(
            "work_id",
            UUID(as_uuid=True),
            sa.ForeignKey("works.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("medium", sa.String(10), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("round", sa.Integer, nullable=False, server_default="0"),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("next_check_at", sa.DateTime(timezone=True)),
        sa.Column("operation_id", UUID(as_uuid=True), sa.ForeignKey("operations.id")),
        sa.UniqueConstraint("owner_id", "work_id", "medium"),
        sa.CheckConstraint("medium IN ('ebook', 'audio')", name="library_upgrade_medium"),
        sa.CheckConstraint("state IN ('active', 'waiting', 'done')", name="library_upgrade_state"),
    )


def downgrade():
    op.drop_table("library_upgrades")
    op.drop_table("mail_settings")
    op.drop_table("reader_settings")
