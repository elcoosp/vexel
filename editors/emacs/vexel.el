;;; vexel.el — the M165 Emacs thin client (milestones/M165.md).
;;
;; "Emacs package" / "Commands: attach selection, buffer, diagnostics,
;; diff; apply patches."
;;
;; Thin client over the companion protocol: every command shells out to
;; the M146 `vexel` CLI (`vexel editor …`, the CLI/LSP-style protocol) —
;; no second daemon, no second wire vocabulary. The core engine
;; (packages/core/src/terminal-editors.ts) plans each command onto the
;; same wire methods the VS Code and JetBrains flavors use; the composer
;; never auto-sends (M96).
;;
;; Install: add this file's directory to load-path and
;; (require 'vexel). Requires the `vexel` CLI on PATH and a running
;; companion daemon (`vexel-companion daemon`).

;;; Code:

(require 'cl-lib)

(defgroup vexel nil
  "The M165 terminal-editor integration (attach selection/buffer/
diagnostics/diff, apply patches) over the vexel CLI."
  :group 'tools)

(defcustom vexel-cli "vexel"
  "The vexel CLI binary (M146)."
  :type 'string
  :group 'vexel)

(defun vexel--workspace-path ()
  "The current file's path relative to the project root, fail-closed."
  (let* ((file (or (buffer-file-name)
                   (user-error "vexel: the current buffer has no file")))
         (root (or (locate-dominating-file file ".git")
                   (user-error "vexel: no project root above %s" file))))
    (file-relative-name file root)))

(defun vexel--run (args)
  "Run `vexel editor ARGS`; error non-zero with the CLI's stderr."
  (let* ((argv (append (list vexel-cli "editor") args))
         (output (with-output-to-string
                   (with-current-buffer standard-output
                     (apply #'call-process vexel-cli nil t nil
                            (append '("editor") args))))))
    ;; call-process exits non-zero on refusal; the CLI prints the named
    ;; reason on stderr — surface it, never guess.
    (when (and (string-empty-p output)
               (not (cl-member "apply-pending" args :test #'equal)))
      (error "vexel: %s failed" (string-join argv " ")))
    output))

(defun vexel--position (point)
  "The LSP-style l:c position of POINT (0-based, the M163 grammar)."
  (save-excursion
    (goto-char point)
    (cons (1- (line-number-at-pos point))
          (current-column))))

;;;###autoload
(defun vexel-attach-selection (beg end)
  "Attach the region BEG..END to the composer (never sends)."
  (interactive "r")
  (let* ((path (vexel--workspace-path))
         (start (vexel--position beg))
         (stop (vexel--position end))
         (text (buffer-substring-no-properties beg end)))
    (vexel--run (list "attach-selection"
                      "--path" path
                      "--start" (format "%d:%d" (car start) (cdr start))
                      "--end" (format "%d:%d" (car stop) (cdr stop))
                      "--text" text))
    (message "vexel: selection attached (%s L%d-L%d)" path (car start) (car stop))))

;;;###autoload
(defun vexel-attach-buffer ()
  "Attach the whole buffer (the core engine composes the L1-L<last>
selection payload)."
  (interactive)
  (let* ((path (vexel--workspace-path))
         (text (buffer-substring-no-properties (point-min) (point-max))))
    (vexel--run (list "attach-buffer" "--path" path "--text" text))
    (message "vexel: buffer attached (%s)" path)))

;;;###autoload
(defun vexel-attach-diagnostics ()
  "Attach flymake diagnostics for the current buffer (telemetry-free:
the core grammar refuses identity-shaped fields by name)."
  (interactive)
  (let* ((path (vexel--workspace-path))
         (items nil))
    (mapc (lambda (diag)
            (let* ((loc (flymake-diagnostic-beg diag))
                   (pos (save-excursion (goto-char loc)
                                        (1- (line-number-at-pos loc)))))
              (push (list (cons 'severity
                                (cl-case (flymake-diagnostic-level diag)
                                  (:error "error")
                                  (:warning "warning")
                                  (t "info")))
                          (cons 'path path)
                          (cons 'line pos)
                          (cons 'message (flymake-diagnostic-text diag)))
                    items)))
          (flymake-diagnostics))
    (when (null items)
      (user-error "vexel: no diagnostics on this buffer"))
    (vexel--run (list "attach-diagnostics"
                      "--params"
                      (json-encode (list (cons 'diagnostics (nreverse items))))))
    (message "vexel: %d diagnostic(s) attached" (length items))))

;;;###autoload
(defun vexel-attach-diff (&optional mode ref)
  "Attach the diff provenance for the current file.
MODE is unstaged (default), staged, or range (then REF is required —
the safe-ref grammar is enforced core-side)."
  (interactive)
  (let* ((mode (or mode 'unstaged))
         (path (vexel--workspace-path))
         (args (list "attach-diff" "--path" path
                     "--mode" (symbol-name mode))))
    (when (eq mode 'range)
      (let ((name (or ref (read-string "vexel: diff range ref: "))))
        (setq args (append args (list "--ref" name)))))
    (vexel--run args)
    (message "vexel: diff attached (%s %s)" path mode)))

;;;###autoload
(defun vexel-apply-pending ()
  "List the pending browser→editor apply requests."
  (interactive)
  (let ((output (vexel--run '("apply-pending"))))
    (message "vexel apply pending: %s" output)))

;;;###autoload
(defun vexel-apply-patch (id)
  "Claim request ID and render its unified patch into a read-only
buffer; the patch header carries the id and fingerprint to ack with."
  (interactive "svexel: apply request id: ")
  (let* ((output (vexel--run (list "apply-patch" "--id" id)))
         (buffer (get-buffer-create (format "*vexel-apply-patch %s*" id))))
    (with-current-buffer buffer
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert output)
        (diff-mode)
        (goto-char (point-min))))
    (pop-to-buffer buffer)
    (message "vexel: apply the patch, then M-x vexel-apply-resolve RET %s" id)))

;;;###autoload
(defun vexel-apply-resolve (id ok fingerprint)
  "Resolve request ID with OK and the FINGERPRINT echoed from the
patch header (the SAME confirm gate the other editor flavors use)."
  (interactive "svexel: apply request id: \nsOK or fail (ok/fail): \nsFingerprint: ")
  (let ((args (list "apply-resolve" "--id" id
                    (if (string-equal ok "ok") "--ok" "--fail"))))
    (when (and fingerprint (not (string-empty-p fingerprint)))
      (setq args (append args (list "--fingerprint" fingerprint))))
    (vexel--run args)
    (message "vexel: apply request %s resolved (%s)" id ok)))

(provide 'vexel)
;;; vexel.el ends here
