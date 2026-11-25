// Spec 013: restore from a backup directory (trellisd restore).
package backup

import "trellis.dev/core/internal/errs"

// Restore restores the backup dir into stateDir with an epoch bump. STUB(T180).
func Restore(dir, stateDir, keyFile string) error {
	return errs.New(errs.EUnavailable, "restore is not implemented yet")
}
