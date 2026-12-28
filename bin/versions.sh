# Functions that bin/install and bin/install-host source.

# The version in a program's output, such as 24.11.1 from "v24.11.1" or "herdr-app 0.1.21".
version_of() { printf %s "$1" | grep -oE '[0-9]+(\.[0-9]+)+' | head -1 || true; }

# Whether version $1 is $2 or later.
at_least() {
  local IFS=.
  local a b i
  a=($1)
  b=($2)
  for ((i = 0; i < ${#b[@]}; i++)); do
    if ((10#${a[i]:-0} > 10#${b[i]})); then return 0; fi
    if ((10#${a[i]:-0} < 10#${b[i]})); then return 1; fi
  done
  return 0
}
