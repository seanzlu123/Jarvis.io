"""Immutable initial Daily-Use MVP schema."""
from alembic import op
import sqlalchemy as sa

revision = "0001_personal_data"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('conversations',
    sa.Column('title', sa.String(length=96), nullable=False),
    sa.Column('title_custom', sa.Boolean(), nullable=False),
    sa.Column('archived', sa.Boolean(), nullable=False),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('principal', sa.String(length=200), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_conversations_principal'), 'conversations', ['principal'], unique=False)
    op.create_index('ix_conversations_principal_updated', 'conversations', ['principal', 'updated_at'], unique=False)
    op.create_table('personal_actions',
    sa.Column('principal', sa.String(length=200), nullable=False),
    sa.Column('key', sa.String(length=64), nullable=False),
    sa.Column('result', sa.Text(), nullable=False),
    sa.PrimaryKeyConstraint('principal', 'key')
    )
    op.create_table('messages',
    sa.Column('conversation_id', sa.String(length=36), nullable=False),
    sa.Column('role', sa.String(length=12), nullable=False),
    sa.Column('content', sa.Text(), nullable=False),
    sa.Column('mode', sa.String(length=5), nullable=False),
    sa.Column('turn_key', sa.String(length=80), nullable=False),
    sa.Column('status', sa.String(length=16), nullable=False),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('principal', sa.String(length=200), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("mode IN ('text','voice')", name='ck_message_mode'),
    sa.CheckConstraint("role IN ('user','assistant')", name='ck_message_role'),
    sa.ForeignKeyConstraint(['conversation_id'], ['conversations.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('principal', 'conversation_id', 'turn_key', 'role', name='uq_message_turn_role')
    )
    op.create_index(op.f('ix_messages_conversation_id'), 'messages', ['conversation_id'], unique=False)
    op.create_index(op.f('ix_messages_principal'), 'messages', ['principal'], unique=False)
    op.create_table('memories',
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('pinned', sa.Boolean(), nullable=False),
    sa.Column('active', sa.Boolean(), nullable=False),
    sa.Column('origin', sa.String(length=8), nullable=False),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('principal', sa.String(length=200), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('source_conversation_id', sa.String(length=36), nullable=True),
    sa.Column('source_message_id', sa.String(length=36), nullable=True),
    sa.CheckConstraint("kind IN ('profile','preference','goal','project','person','commitment','other')", name='ck_memory_kind'),
    sa.CheckConstraint("origin = 'explicit'", name='ck_memory_explicit'),
    sa.ForeignKeyConstraint(['source_conversation_id'], ['conversations.id'], ),
    sa.ForeignKeyConstraint(['source_message_id'], ['messages.id'], ),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_memories_principal'), 'memories', ['principal'], unique=False)
    op.create_table('tasks',
    sa.Column('title', sa.String(length=240), nullable=False),
    sa.Column('notes', sa.Text(), nullable=True),
    sa.Column('status', sa.String(length=12), nullable=False),
    sa.Column('due_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('due_text', sa.String(length=160), nullable=True),
    sa.Column('priority', sa.String(length=8), nullable=False),
    sa.Column('completed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.String(length=36), nullable=False),
    sa.Column('principal', sa.String(length=200), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('source_conversation_id', sa.String(length=36), nullable=True),
    sa.Column('source_message_id', sa.String(length=36), nullable=True),
    sa.CheckConstraint("priority IN ('low','normal','high')", name='ck_task_priority'),
    sa.CheckConstraint("status IN ('open','completed','cancelled')", name='ck_task_status'),
    sa.ForeignKeyConstraint(['source_conversation_id'], ['conversations.id'], ),
    sa.ForeignKeyConstraint(['source_message_id'], ['messages.id'], ),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_tasks_principal'), 'tasks', ['principal'], unique=False)
    op.create_index('ix_tasks_principal_status_due', 'tasks', ['principal', 'status', 'due_at'], unique=False)


def downgrade():
    op.drop_index('ix_tasks_principal_status_due', table_name='tasks')
    op.drop_index(op.f('ix_tasks_principal'), table_name='tasks')
    op.drop_table('tasks')
    op.drop_index(op.f('ix_memories_principal'), table_name='memories')
    op.drop_table('memories')
    op.drop_index(op.f('ix_messages_principal'), table_name='messages')
    op.drop_index(op.f('ix_messages_conversation_id'), table_name='messages')
    op.drop_table('messages')
    op.drop_table('personal_actions')
    op.drop_index('ix_conversations_principal_updated', table_name='conversations')
    op.drop_index(op.f('ix_conversations_principal'), table_name='conversations')
    op.drop_table('conversations')
