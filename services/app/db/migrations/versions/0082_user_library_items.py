"""Per-user isolated library items backed by shared library assets."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0082_user_library_items"
down_revision = "0081_reading_progress"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "user_library_items",
        sa.Column(
            "user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "work_id",
            UUID(as_uuid=True),
            sa.ForeignKey("works.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("medium", sa.String(16), primary_key=True),
        sa.Column(
            "added_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("medium IN ('ebook', 'audio')", name="ck_user_library_items_medium"),
    )
    op.create_index(
        "ix_user_library_items_user_medium",
        "user_library_items",
        ["user_id", "medium"],
    )
    op.create_index(
        "ix_user_library_items_work_medium",
        "user_library_items",
        ["work_id", "medium"],
    )

    # Backfill existing library inventory for admin accounts so no books disappear on upgrade.
    op.execute(
        sa.text(
            """
            INSERT INTO user_library_items (user_id, work_id, medium)
            SELECT DISTINCT u.id, COALESCE(w.redirect_to, ac.work_id), la.medium
            FROM users u
            CROSS JOIN asset_contains ac
            JOIN library_assets la ON la.id = ac.asset_id
            JOIN works w ON w.id = ac.work_id
            WHERE u.role = 'admin'
              AND la.medium IN ('ebook', 'audio')
              AND la.state IN ('present', 'stale')
            ON CONFLICT DO NOTHING
            """
        )
    )

    # Backfill books that any user previously requested and had satisfied.
    op.execute(
        sa.text(
            """
            INSERT INTO user_library_items (user_id, work_id, medium)
            SELECT DISTINCT ai.owner_id, COALESCE(w.redirect_to, ai.work_id), la.medium
            FROM acquisition_intents ai
            JOIN acquisition_targets at ON at.intent_id = ai.id
            JOIN library_assets la ON la.id = at.satisfied_asset_id
            JOIN works w ON w.id = ai.work_id
            WHERE la.medium IN ('ebook', 'audio')
            ON CONFLICT DO NOTHING
            """
        )
    )


def downgrade():
    op.drop_index("ix_user_library_items_work_medium", table_name="user_library_items")
    op.drop_index("ix_user_library_items_user_medium", table_name="user_library_items")
    op.drop_table("user_library_items")
