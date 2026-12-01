/**
 * Bounded offset-based ring buffer for run events and diagnostic output.
 * Consumers poll via `readFrom(offset)` without mutating or stealing deltas.
 */

export class EventRing {
	/** @param {number} [maxItems] */
	constructor(maxItems = 2_000) {
		this.maxItems =
			Number.isFinite(maxItems) && maxItems > 0 ? Math.floor(maxItems) : 2_000;
		this.baseOffset = 0;
		this.items = [];
	}

	/** Append one event/item and return its monotonic offset. */
	append(item) {
		const offset = this.baseOffset + this.items.length;
		this.items.push(item);
		if (this.items.length > this.maxItems) {
			const drop = this.items.length - this.maxItems;
			this.items.splice(0, drop);
			this.baseOffset += drop;
		}
		return offset;
	}

	/**
	 * Read items starting at `offset` (0-based monotonic index).
	 * @param {number} [offset]
	 */
	readFrom(offset = 0) {
		const requested =
			Number.isFinite(offset) && offset >= 0 ? Math.floor(offset) : 0;
		const nextOffset = this.baseOffset + this.items.length;
		if (requested < this.baseOffset) {
			return {
				items: [...this.items],
				nextOffset,
				lossy: true,
			};
		}
		const startIndex = requested - this.baseOffset;
		return {
			items: startIndex >= this.items.length ? [] : this.items.slice(startIndex),
			nextOffset,
			lossy: false,
		};
	}
}
