"""PTY bridge used when node-pty is unavailable (POSIX only, stdlib only).

argv: shell cols rows. stdin -> terminal input, terminal output -> stdout,
fd 3 carries "cols rows\\n" resize lines. Exits when the shell exits or stdin closes.
"""
import errno, fcntl, os, pty, select, signal, struct, sys, termios


def winsize(fd, cols, rows):
	try:
		fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
	except OSError:
		pass


def main():
	shell, cols, rows = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
	# Check fd 3 before forking: pty.fork() would otherwise reuse the number for the master.
	try:
		os.fstat(3)
		control = 3
	except OSError:
		control = None
	pid, master = pty.fork()
	if pid == 0:
		os.execvp(shell, [shell])
	winsize(master, cols, rows)

	def stop(*_):
		try:
			os.killpg(pid, signal.SIGHUP)
		except OSError:
			pass
		sys.exit(0)

	signal.signal(signal.SIGTERM, stop)
	signal.signal(signal.SIGHUP, stop)
	pending = b""
	sources = [master, 0] + ([control] if control is not None else [])
	while True:
		try:
			ready, _, _ = select.select(sources, [], [])
		except InterruptedError:
			continue
		if master in ready:
			try:
				data = os.read(master, 65536)
			except OSError as error:
				if error.errno != errno.EIO:
					raise
				data = b""
			if not data:
				break
			os.write(1, data)
		if 0 in ready:
			data = os.read(0, 65536)
			if not data:
				stop()
			while data:
				data = data[os.write(master, data):]
		if control is not None and control in ready:
			data = os.read(control, 4096)
			if not data:
				sources.remove(control)
				continue
			pending += data
			*lines, pending = pending.split(b"\n")
			for line in lines:
				parts = line.split()
				if len(parts) == 2:
					winsize(master, int(parts[0]), int(parts[1]))
	try:
		os.waitpid(pid, 0)
	except OSError:
		pass


if __name__ == "__main__":
	main()
