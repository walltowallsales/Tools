# SellerChamp Tools Suite v1.57 — Returns v2.51

- Renamed 1. Return Intake to 1. Incoming.
- Combined observations and instructions into Observations / Notes / Special Instructions.
- Existing records retain both observations and notes when reviewed or printed.
- PDF prints combined notes in a border and bold RETURN TO INVENTORY, PUT IN RESERVE, or CREATE A NEW ITEM without a Decision prefix.
- Removed forced page-top scrolling after processing actions; refreshing the queue preserves the page position.
- Retains the existing partial SKU/title search in Process Returns.
- Regenerated the dependency lockfile because the prior archive referenced an unavailable mime-db release.

Validation: PDF generation for all decisions and long notes; existing returns UI, endpoint, inventory verification, and suite checks.
