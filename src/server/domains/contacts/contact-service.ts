import crypto from 'node:crypto';
import type { AppDatabase } from '../../storage/database.ts';
import type { ContactDTO } from '../../../shared/contracts.ts';
import {
  extractPhoneFromJid,
  mergeContactJids,
  normalizeTargetInput,
} from '../instances/jid-resolver.ts';

interface ContactRow {
  id: string;
  instance_id: string;
  canonical_jid: string;
  pn_jid: string | null;
  lid_jid: string | null;
  phone_number: string | null;
  display_name: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function mapContactRow(row: ContactRow): ContactDTO {
  return {
    id: row.id,
    instanceId: row.instance_id,
    canonicalJid: row.canonical_jid,
    pnJid: row.pn_jid,
    lidJid: row.lid_jid,
    phoneNumber: row.phone_number,
    displayName: row.display_name,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ContactService {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  listContacts(instanceIds: string[], search?: string): ContactDTO[] {
    if (instanceIds.length === 0) return [];
    const placeholders = instanceIds.map(() => '?').join(', ');
    const query = search?.trim() ? `%${search.trim().toLowerCase()}%` : null;

    if (query) {
      const rows = this.db
        .prepare(
          `SELECT * FROM contacts
           WHERE instance_id IN (${placeholders})
             AND (
               LOWER(display_name) LIKE ?
               OR LOWER(COALESCE(phone_number, '')) LIKE ?
               OR LOWER(canonical_jid) LIKE ?
               OR LOWER(COALESCE(lid_jid, '')) LIKE ?
             )
           ORDER BY updated_at DESC`
        )
        .all(...instanceIds, query, query, query, query) as ContactRow[];
      return rows.map(mapContactRow);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM contacts
         WHERE instance_id IN (${placeholders})
         ORDER BY updated_at DESC`
      )
      .all(...instanceIds) as ContactRow[];
    return rows.map(mapContactRow);
  }

  getContactById(contactId: string): ContactDTO | null {
    const row = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId) as ContactRow | undefined;
    return row ? mapContactRow(row) : null;
  }

  findByAnyJid(instanceId: string, jid: string): ContactDTO | null {
    const row = this.db
      .prepare(
        `SELECT * FROM contacts
         WHERE instance_id = ?
           AND (canonical_jid = ? OR pn_jid = ? OR lid_jid = ?)
         LIMIT 1`
      )
      .get(instanceId, jid, jid, jid) as ContactRow | undefined;
    return row ? mapContactRow(row) : null;
  }

  /**
   * Resolves or upserts a contact cleanly, unifying PN & LID into a single record when correlated.
   */
  upsertFromWhatsApp(input: {
    instanceId: string;
    primaryJid: string;
    altJid?: string | null;
    displayName?: string | null;
  }): ContactDTO {
    const merged = mergeContactJids({
      primaryJid: input.primaryJid,
      altJid: input.altJid ?? null,
    });

    const existing =
      this.findByAnyJid(input.instanceId, merged.canonicalJid) ??
      (merged.pnJid ? this.findByAnyJid(input.instanceId, merged.pnJid) : null) ??
      (merged.lidJid ? this.findByAnyJid(input.instanceId, merged.lidJid) : null);

    const now = new Date().toISOString();

    if (existing) {
      const unified = mergeContactJids({
        primaryJid: existing.canonicalJid,
        altJid: input.primaryJid,
        knownPn: existing.pnJid ?? merged.pnJid,
        knownLid: existing.lidJid ?? merged.lidJid,
      });

      const nextName =
        input.displayName && input.displayName.trim() && input.displayName.trim() !== existing.phoneNumber
          ? input.displayName.trim()
          : existing.displayName;

      // Avoid UNIQUE collision if canonicalJid upgrades from LID -> PN while another PN contact already exists
      const duplicateByCanonical =
        unified.canonicalJid !== existing.canonicalJid
          ? this.findByAnyJid(input.instanceId, unified.canonicalJid)
          : null;

      const targetId = duplicateByCanonical ? duplicateByCanonical.id : existing.id;

      this.db
        .prepare(
          `UPDATE contacts
           SET canonical_jid = ?, pn_jid = ?, lid_jid = ?, phone_number = ?, display_name = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          unified.canonicalJid,
          unified.pnJid,
          unified.lidJid,
          unified.phoneNumber ?? extractPhoneFromJid(unified.canonicalJid),
          nextName,
          now,
          targetId
        );

      const updated = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(targetId) as ContactRow;
      return mapContactRow(updated);
    }

    const fallbackName =
      input.displayName?.trim() ||
      merged.phoneNumber ||
      merged.canonicalJid.split('@')[0] ||
      merged.canonicalJid;

    const id = `cnt_${crypto.randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO contacts (id, instance_id, canonical_jid, pn_jid, lid_jid, phone_number, display_name, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        input.instanceId,
        merged.canonicalJid,
        merged.pnJid,
        merged.lidJid,
        merged.phoneNumber,
        fallbackName,
        now,
        now
      );

    const created = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as ContactRow;
    return mapContactRow(created);
  }

  createOrUpdateManual(input: {
    instanceId: string;
    target: string;
    displayName?: string;
    notes?: string;
  }): ContactDTO {
    const parsed = normalizeTargetInput(input.target);
    const contact = this.upsertFromWhatsApp({
      instanceId: input.instanceId,
      primaryJid: parsed.normalizedJid,
      displayName: input.displayName,
    });

    if (input.notes !== undefined) {
      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE contacts SET notes = ?, updated_at = ? WHERE id = ?')
        .run(input.notes.trim() || null, now, contact.id);
      return this.getContactById(contact.id)!;
    }

    return contact;
  }

  updateContact(
    contactId: string,
    patch: { displayName?: string; notes?: string | null }
  ): ContactDTO {
    const existing = this.getContactById(contactId);
    if (!existing) {
      throw new Error('Contato não encontrado.');
    }
    const nextName =
      patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName;
    if (nextName.length < 1) {
      throw new Error('Nome do contato é obrigatório.');
    }
    const nextNotes = patch.notes !== undefined ? (patch.notes?.trim() || null) : existing.notes;
    const now = new Date().toISOString();

    this.db
      .prepare('UPDATE contacts SET display_name = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextNotes, now, contactId);

    return this.getContactById(contactId)!;
  }

  linkPnAndLid(instanceId: string, pnJid: string, lidJid: string): ContactDTO | null {
    const normalizedPn = normalizeTargetInput(pnJid).normalizedJid;
    const normalizedLid = normalizeTargetInput(lidJid).normalizedJid;
    const byPn = this.findByAnyJid(instanceId, normalizedPn);
    const byLid = this.findByAnyJid(instanceId, normalizedLid);

    if (!byPn && !byLid) {
      return this.upsertFromWhatsApp({
        instanceId,
        primaryJid: normalizedPn,
        altJid: normalizedLid,
      });
    }

    const target = byPn ?? byLid!;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE contacts
         SET canonical_jid = ?, pn_jid = ?, lid_jid = ?, phone_number = COALESCE(phone_number, ?), updated_at = ?
         WHERE id = ?`
      )
      .run(
        normalizedPn,
        normalizedPn,
        normalizedLid,
        extractPhoneFromJid(normalizedPn),
        now,
        target.id
      );

    return this.getContactById(target.id);
  }
}
