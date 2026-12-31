function CodeBlock(block)
  local file = block.attributes.model
  if file then
    local input = assert(io.open(quarto.project.directory .. "/assets/examples/" .. file))
    block.text = input:read("*a"):gsub("\n$", "")
    input:close()
  end
  return block
end
