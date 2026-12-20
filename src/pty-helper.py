"""PTY bridge used when node-pty is unavailable (POSIX only, stdlib only).

argv: shell cols rows. stdin -> terminal input, terminal output -> stdout,
fd 3 carries "cols rows\\n" resize lines. Exits when the shell exits or stdin closes.
"""
import errno, fcntl, os, pty, select, signal, struct, sys, termios, time


def write_all(fd, data):
	view = memoryview(data)
	while view:
		written = os.write(fd, view)
		if written <= 0:
			raise OSError(errno.EIO, "short write")
		view = view[written:]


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
		deadline = time.monotonic() + 0.5
		while time.monotonic() < deadline:
			try:
				done, _ = os.waitpid(pid, os.WNOHANG)
				if done:
					break
			except OSError:
				break
			time.sleep(0.05)
		else:
			try:
				os.killpg(pid, signal.SIGKILL)
			except OSError:
				pass
			try:
				os.waitpid(pid, 0)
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
			try:
				write_all(1, data)
			except OSError:
				stop()
		if 0 in ready:
			data = os.read(0, 65536)
			if not data:
				stop()
			try:
				write_all(master, data)
			except OSError:
				break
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
					try:
						winsize(master, int(parts[0]), int(parts[1]))
					except ValueError:
						pass
	try:
		os.waitpid(pid, 0)
	except OSError:
		pass


if __name__ == "__main__":
	main()
